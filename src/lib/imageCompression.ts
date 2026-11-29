/** Images heavier than this are compressed before they are sent. */
export const COMPRESS_IMAGES_ABOVE_BYTES = 1024 * 1024;
/** The largest image the app tries to compress; bigger ones would strain the browser. */
export const MAX_COMPRESSIBLE_IMAGE_BYTES = 50 * 1024 * 1024;
/** Longest side of a compressed image: enough for a 1440p screenshot at full size. */
export const MAX_IMAGE_DIMENSION = 2560;
const QUALITY = 0.85;

/** Formats a canvas can re-encode without losing anything visible. GIFs stay as they are. */
const compressibleTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/bmp"]);

export function isCompressibleImage(file: File) {
  return compressibleTypes.has(file.type);
}

/** Animated PNG and WebP files would be flattened to their first frame. */
async function isAnimated(file: File) {
  const head = new TextDecoder("latin1").decode(await file.slice(0, 64 * 1024).arrayBuffer());
  if (file.type === "image/png") return head.includes("acTL");
  return file.type === "image/webp" && head.includes("ANIM");
}

function encode(canvas: HTMLCanvasElement, type: string) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

function draw(image: ImageBitmap, width: number, height: number, background?: string) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas indisponível.");
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

/**
 * Returns a lighter WebP (JPEG where the browser cannot write WebP) version of a
 * heavy image, or the file itself when it is light, not a still image, cannot be
 * read, or would not get smaller.
 */
export async function compressImage(file: File): Promise<File> {
  if (!isCompressibleImage(file) || file.size <= COMPRESS_IMAGES_ABOVE_BYTES || file.size > MAX_COMPRESSIBLE_IMAGE_BYTES) return file;
  try {
    if (await isAnimated(file)) return file;
    const image = await createImageBitmap(file);
    try {
      const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(image.width, image.height));
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      let blob = await encode(draw(image, width, height), "image/webp");
      // A browser that cannot write WebP answers with PNG. JPEG has no transparency.
      if (blob?.type !== "image/webp") blob = await encode(draw(image, width, height, "#ffffff"), "image/jpeg");
      if (!blob || blob.size >= file.size) return file;
      const extension = blob.type === "image/webp" ? "webp" : "jpg";
      return new File([blob], `${file.name.replace(/\.[^.]*$/, "") || "imagem"}.${extension}`, { type: blob.type, lastModified: file.lastModified });
    } finally {
      image.close();
    }
  } catch {
    return file;
  }
}
