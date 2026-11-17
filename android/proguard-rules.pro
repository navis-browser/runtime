# Preserve JNI annotations and every generated/native entry point. Product
# builds must not rely on a blanket keep of the historical GeckoView API.
-keepattributes *Annotation*

-keepclasseswithmembers,includedescriptorclasses class * {
    native <methods>;
}

-keep class org.mozilla.gecko.mozglue.JNIObject { *; }
-keep class * extends org.mozilla.gecko.mozglue.JNIObject { *; }

-keep @interface org.mozilla.gecko.annotation.JNITarget
-keep @org.mozilla.gecko.annotation.JNITarget class * { *; }
-keepclasseswithmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.JNITarget *;
}

# Pinned Gecko's handwritten camera JNI uses this annotation rather than
# generated WrapForJNI bindings. Preserve its classes, members and descriptors.
-keep @interface org.mozilla.gecko.annotation.WebRTCJNITarget
-keep @org.mozilla.gecko.annotation.WebRTCJNITarget class *
-keepclassmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.WebRTCJNITarget *;
}
-keepclassmembers,includedescriptorclasses @org.mozilla.gecko.annotation.WebRTCJNITarget class * {
    *;
}
-keepclasseswithmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.WebRTCJNITarget <methods>;
}
-keepclasseswithmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.WebRTCJNITarget <fields>;
}

-keep @interface org.mozilla.gecko.annotation.WrapForJNI
-keep @org.mozilla.gecko.annotation.WrapForJNI class *
-keepclasseswithmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.WrapForJNI *;
}
-keepclassmembers,includedescriptorclasses @org.mozilla.gecko.annotation.WrapForJNI class * {
    *;
}

-keep @interface org.mozilla.gecko.annotation.ReflectionTarget
-keep @org.mozilla.gecko.annotation.ReflectionTarget class * { *; }
-keepclasseswithmembers,includedescriptorclasses class * {
    @org.mozilla.gecko.annotation.ReflectionTarget *;
}

-keep class org.mozilla.gecko.process.GeckoChildProcessServices { *; }
-keep class org.mozilla.gecko.process.GeckoChildProcessServices$* { *; }

-dontwarn java.beans.BeanInfo
-dontwarn java.beans.FeatureDescriptor
-dontwarn java.beans.IntrospectionException
-dontwarn java.beans.Introspector
-dontwarn java.beans.PropertyDescriptor

# Keep the immutable native/Java package identity independently auditable after R8.
-keep class org.mozilla.geckoview.BuildConfig {
    public static final java.lang.String MOZ_APP_BUILDID;
}
