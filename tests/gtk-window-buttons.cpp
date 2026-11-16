/* SPDX-License-Identifier: MPL-2.0 */
#include "GtkWindowButtons.h"
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

using namespace mozilla::widget::GtkWindowButtons;

static void Drain() {
  for (unsigned n = 0; g_main_context_pending(nullptr); ++n) {
    assert(n < 200);
    g_main_context_iteration(nullptr, FALSE);
  }
}

static std::vector<uint32_t> Paint(Kind kind, GtkStateFlags state,
                                   bool maximized, double scale) {
  auto& button = Get(kind);
  auto size = button.MinimumSize();
  assert(size.width > 0 && size.height > 0);
  const int width = std::lround(size.width * scale);
  const int height = std::lround(size.height * scale);
  auto* surface =
      cairo_image_surface_create(CAIRO_FORMAT_ARGB32, width, height);
  auto* cr = cairo_create(surface);
  cairo_scale(cr, scale, scale);
  button.Draw(cr, size.width, size.height, std::ceil(scale), state, maximized);
  assert(cairo_status(cr) == CAIRO_STATUS_SUCCESS);
  cairo_destroy(cr);
  cairo_surface_flush(surface);
  std::vector<uint32_t> result(width * height);
  for (int y = 0; y < height; ++y) {
    std::memcpy(result.data() + y * width,
                cairo_image_surface_get_data(surface) +
                    y * cairo_image_surface_get_stride(surface),
                width * 4);
  }
  cairo_surface_destroy(surface);
  return result;
}

int main(int argc, char** argv) {
  gtk_init(&argc, &argv);
  g_object_set(gtk_settings_get_default(), "gtk-enable-animations", TRUE,
               nullptr);
  if (argc == 2 && std::strcmp(argv[1], "--native-theme") == 0) {
    gchar* name = nullptr;
    g_object_get(gtk_settings_get_default(), "gtk-theme-name", &name, nullptr);
    std::printf("Native GTK theme: %s\n", name);
    g_free(name);
    for (auto kind :
         {Kind::Minimize, Kind::Maximize, Kind::Restore, Kind::Close}) {
      const auto size = Get(kind).MinimumSize(kind == Kind::Restore);
      std::printf("kind=%u native-size=%dx%d", unsigned(kind), size.width,
                  size.height);
      for (auto state : {GTK_STATE_FLAG_NORMAL, GTK_STATE_FLAG_PRELIGHT,
                         GTK_STATE_FLAG_ACTIVE, GTK_STATE_FLAG_BACKDROP}) {
        auto pixels = Paint(kind, state, kind == Kind::Restore, 1);
        uint64_t hash = 1469598103934665603ULL;
        bool visible = false;
        for (auto pixel : pixels) {
          hash = (hash ^ pixel) * 1099511628211ULL;
          visible |= (pixel >> 24) != 0;
        }
        assert(visible);
        std::printf(" state%u=%016lx", unsigned(state), hash);
      }
      std::puts("");
    }
    Reset();
    return 0;
  }
  auto* provider = gtk_css_provider_new();
  const char* css = R"CSS(
    headerbar button.titlebutton {
      min-width: 24px; min-height: 22px; padding: 0; margin: 0;
      border: 0; border-radius: 0; box-shadow: none; background-image: none;
      background-color: #112233;
      transition: background-color 5s;
    }
    headerbar button.titlebutton image { color: transparent; }
    headerbar button.titlebutton:hover { background-color: #224466; }
    headerbar button.titlebutton:active { background-color: #336699; }
    headerbar button.titlebutton:backdrop { background-color: #445566; }
    headerbar button.titlebutton:backdrop:hover { background-color: #556677; }
    headerbar button.titlebutton:backdrop:active { background-color: #667788; }
    headerbar button.titlebutton:focus { background-color: #886644; }
    headerbar button.titlebutton:disabled { background-color: #888888; }
    .maximized headerbar button.titlebutton.maximize {
      background-color: #7799bb;
    }
  )CSS";
  GError* error = nullptr;
  assert(gtk_css_provider_load_from_data(provider, css, -1, &error));
  assert(!error);
  gtk_style_context_add_provider_for_screen(
      gdk_screen_get_default(), GTK_STYLE_PROVIDER(provider),
      GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
  struct State {
    GtkStateFlags flags;
    uint32_t color;
  } states[] = {
      {GTK_STATE_FLAG_NORMAL, 0xff112233},
      {GTK_STATE_FLAG_PRELIGHT, 0xff224466},
      {GtkStateFlags(GTK_STATE_FLAG_PRELIGHT | GTK_STATE_FLAG_ACTIVE),
       0xff336699},
      {GTK_STATE_FLAG_BACKDROP, 0xff445566},
      {GtkStateFlags(GTK_STATE_FLAG_BACKDROP | GTK_STATE_FLAG_PRELIGHT),
       0xff556677},
      {GtkStateFlags(GTK_STATE_FLAG_BACKDROP | GTK_STATE_FLAG_PRELIGHT |
                     GTK_STATE_FLAG_ACTIVE),
       0xff667788},
      {GTK_STATE_FLAG_FOCUSED, 0xff886644},
      {GTK_STATE_FLAG_INSENSITIVE, 0xff888888},
  };
  unsigned checks = 0;
  for (double scale : {1.0, 1.5, 2.0}) {
    for (auto kind :
         {Kind::Minimize, Kind::Maximize, Kind::Restore, Kind::Close}) {
      for (const auto& state : states) {
        auto pixels = Paint(kind, state.flags, false, scale);
        if (pixels.at(std::lround(5 * scale)) != state.color) {
          std::fprintf(stderr,
                       "kind=%u state=%u scale=%g pixel=%08x expected=%08x\n",
                       unsigned(kind), unsigned(state.flags), scale,
                       pixels.at(std::lround(5 * scale)), state.color);
        }
        assert(pixels.at(std::lround(5 * scale)) == state.color);
        ++checks;
      }
    }
    for (auto kind : {Kind::Maximize, Kind::Restore}) {
      assert(Paint(kind, GTK_STATE_FLAG_NORMAL, true, scale)
                 .at(std::lround(5 * scale)) == 0xff7799bb);
      assert(Paint(kind, GTK_STATE_FLAG_NORMAL, false, scale)
                 .at(std::lround(5 * scale)) == 0xff112233);
      checks += 2;
    }
  }
  // Theme invalidation destroys the native hierarchy and recreates it with
  // the next style, without retaining stale handles or missing artwork.
  Reset();
  assert(Paint(Kind::Close, GTK_STATE_FLAG_NORMAL, false, 1).at(5) ==
         0xff112233);
  const auto ordinarySize = Get(Kind::Close).MinimumSize();
  gchar* originalFont = nullptr;
  g_object_get(gtk_settings_get_default(), "gtk-font-name", &originalFont,
               nullptr);
  g_object_set(gtk_settings_get_default(), "gtk-font-name", "Sans 28", nullptr);
  Drain();
  Reset();
  const auto largeFontSize = Get(Kind::Close).MinimumSize();
  std::fprintf(stderr, "Font adaptation: %dx%d -> %dx%d\n", ordinarySize.width,
               ordinarySize.height, largeFontSize.width, largeFontSize.height);
  assert(largeFontSize.height > ordinarySize.height);
  assert(largeFontSize.width > ordinarySize.width);
  assert(Paint(Kind::Close, GTK_STATE_FLAG_PRELIGHT, false, 1).at(5) ==
         0xff224466);
  g_object_set(gtk_settings_get_default(), "gtk-font-name", originalFont,
               nullptr);
  g_free(originalFont);
  Drain();
  Reset();
  const char* replacement = R"CSS(
    headerbar button.titlebutton {
      min-width: 46px; min-height: 30px; padding: 0; margin: 0;
      border: 0; border-radius: 0; box-shadow: none; background-image: none;
      background-color: #83b45a;
    }
    headerbar button.titlebutton image { color: transparent; }
  )CSS";
  assert(gtk_css_provider_load_from_data(provider, replacement, -1, &error));
  assert(!error);
  Drain();
  Reset();
  const auto changedSize = Get(Kind::Close).MinimumSize();
  assert(changedSize.width == 52 && changedSize.height == 30);
  assert(Paint(Kind::Close, GTK_STATE_FLAG_NORMAL, false, 1).at(5) ==
         0xff83b45a);
  Reset();
  gtk_style_context_remove_provider_for_screen(gdk_screen_get_default(),
                                               GTK_STYLE_PROVIDER(provider));
  g_object_unref(provider);
  std::printf("PASS %u native GTK state/scale/restore checks and cache reset\n",
              checks);
}
