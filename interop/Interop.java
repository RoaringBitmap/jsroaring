// Checks the files written by cases.js with RoaringBitmap. Usage: Interop <dir> <cases>
import java.io.*;
import java.nio.file.*;
import java.util.Arrays;
import org.roaringbitmap.RoaringBitmap;
import org.roaringbitmap.longlong.Roaring64Bitmap;
import org.roaringbitmap.longlong.Roaring64NavigableMap;

public class Interop {
  static Path dir;

  static void check(boolean ok, String message) {
    if (!ok) {
      System.err.println("java: " + message);
      System.exit(1);
    }
  }

  static byte[] read(String name) throws IOException {
    return Files.readAllBytes(dir.resolve("js").resolve(name));
  }

  static DataInputStream input(byte[] bytes) {
    return new DataInputStream(new ByteArrayInputStream(bytes));
  }

  static byte[] bytes(RoaringBitmap b) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    b.serialize(new DataOutputStream(out));
    return out.toByteArray();
  }

  static byte[] bytes(Roaring64NavigableMap b) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    b.serializePortable(new DataOutputStream(out));
    return out.toByteArray();
  }

  static RoaringBitmap load32(String name) throws IOException {
    byte[] data = read(name);
    RoaringBitmap b = new RoaringBitmap();
    b.deserialize(input(data));
    check(Arrays.equals(bytes(b), data), name + ": different bytes");
    return b;
  }

  static Roaring64NavigableMap load64(String name) throws IOException {
    byte[] data = read(name);
    Roaring64NavigableMap b = new Roaring64NavigableMap();
    b.deserializePortable(input(data));
    check(Arrays.equals(bytes(b), data), name + ": different bytes");
    // the other 64-bit class
    Roaring64Bitmap c = new Roaring64Bitmap();
    c.deserializePortable(input(data));
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    c.serializePortable(new DataOutputStream(out));
    check(Arrays.equals(out.toByteArray(), data), name + ": different bytes (Roaring64Bitmap)");
    check(Arrays.equals(c.toArray(), b.toArray()), name + ": different values (Roaring64Bitmap)");
    return b;
  }

  static void result32(String name, RoaringBitmap b) throws IOException {
    check(b.equals(load32(name)), name + ": different values");
    Files.write(dir.resolve("java").resolve(name), bytes(b));
  }

  static void result64(String name, Roaring64NavigableMap b) throws IOException {
    // in-place operations might leave empty buckets, so compare the values
    Roaring64NavigableMap ours = load64(name);
    check(Arrays.equals(b.toArray(), ours.toArray()), name + ": different values");
    Files.write(dir.resolve("java").resolve(name), bytes(b));
  }

  public static void main(String[] args) throws IOException {
    dir = Paths.get(args[0]);
    int cases = Integer.parseInt(args[1]);
    for (int i = 0; i < cases; i++) {
      String p = "32." + i + ".";
      RoaringBitmap a = load32(p + "a");
      RoaringBitmap b = load32(p + "b");
      result32(p + "and", RoaringBitmap.and(a, b));
      result32(p + "or", RoaringBitmap.or(a, b));
      result32(p + "xor", RoaringBitmap.xor(a, b));
      result32(p + "andNot", RoaringBitmap.andNot(a, b));
      RoaringBitmap c = load32(p + "noruns");
      check(c.equals(a), p + "noruns: different values");
      c.runOptimize();
      check(Arrays.equals(bytes(c), read(p + "optimized")), p + "optimized: different bytes");

      p = "64." + i + ".";
      Roaring64NavigableMap x = load64(p + "b");
      Roaring64NavigableMap y;
      y = load64(p + "a"); y.and(x); result64(p + "and", y);
      y = load64(p + "a"); y.or(x); result64(p + "or", y);
      y = load64(p + "a"); y.xor(x); result64(p + "xor", y);
      y = load64(p + "a"); y.andNot(x); result64(p + "andNot", y);
      y = load64(p + "noruns");
      check(Arrays.equals(y.toArray(), load64(p + "a").toArray()), p + "noruns: different values");
      y.runOptimize();
      check(Arrays.equals(bytes(y), read(p + "optimized")), p + "optimized: different bytes");
    }
    System.out.println("java: agrees with our files (" + cases + " cases, 32-bit and 64-bit)");
  }
}
