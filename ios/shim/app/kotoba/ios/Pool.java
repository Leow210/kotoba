package app.kotoba.ios;

/**
 * An Objective-C autorelease pool around a unit of Java work. J2ObjC's runtime leaves temporary objects in the thread's
 * autorelease pool, which only drains when the thread's task ends, so a long import grows by gigabytes and iOS kills the
 * app. The shared loops are wrapped in push/pop by ios/patch-sources.py when the core is translated.
 */
public final class Pool {
    private Pool() {}

    /*-[
    extern void *objc_autoreleasePoolPush(void);
    extern void objc_autoreleasePoolPop(void *pool);
    ]-*/

    public static native long push() /*-[ return (jlong)objc_autoreleasePoolPush(); ]-*/;
    public static native void pop(long pool) /*-[ objc_autoreleasePoolPop((void *)pool); ]-*/;

    /**
     * Whole-file reads and writes with plain streams. J2ObjC's java.nio.file.Files.write and readAllBytes go through
     * Files.newByteChannel, which throws a NullPointerException on the iPad. patch-sources.py points the shared classes'
     * calls here. (They live in this class because the Xcode project lists its translated files one by one.)
     */
    public static java.nio.file.Path writeFile(java.nio.file.Path path, byte[] data) throws java.io.IOException {
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(path.toString())) { out.write(data); }
        return path;
    }

    public static byte[] readFile(java.nio.file.Path path) throws java.io.IOException {
        java.io.File file = new java.io.File(path.toString());
        try (java.io.DataInputStream in = new java.io.DataInputStream(new java.io.FileInputStream(file))) {
            long length = file.length();
            if (length > Integer.MAX_VALUE - 8) throw new java.io.IOException("That file is too large.");
            byte[] data = new byte[(int) length];
            in.readFully(data);
            return data;
        }
    }
}
