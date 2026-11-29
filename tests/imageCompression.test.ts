// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPRESS_IMAGES_ABOVE_BYTES, MAX_COMPRESSIBLE_IMAGE_BYTES, compressImage } from "../src/lib/imageCompression.ts";

let decoded: { width: number; height: number; close: () => void };
let canvases: { width: number; height: number; type: string; fill?: string }[];
/** Size of what the fake canvas writes, and whether it knows WebP. */
let encodedSize: number;
let webpSupported: boolean;

beforeEach(() => {
  decoded = { width: 1920, height: 1080, close: vi.fn() };
  canvases = [];
  encodedSize = 200_000;
  webpSupported = true;
  vi.stubGlobal("createImageBitmap", vi.fn(async () => decoded));
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
    if (tag !== "canvas") return createElement(tag);
    const record = { width: 0, height: 0, type: "", fill: undefined as string | undefined };
    canvases.push(record);
    return Object.assign(record, {
      getContext: () => ({ fillRect: () => undefined, drawImage: () => undefined, set fillStyle(value: string) { record.fill = value; } }),
      toBlob: (resolve: (blob: Blob) => void, type: string) => {
        record.type = type === "image/webp" && !webpSupported ? "image/png" : type;
        resolve(new Blob([new Uint8Array(encodedSize)], { type: record.type }));
      },
    }) as unknown as HTMLElement;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const image = (size = COMPRESS_IMAGES_ABOVE_BYTES + 1, name = "pouso.final.png", type = "image/png", content = "") =>
  new File([content, new Uint8Array(size - content.length)], name, { type });

describe("compressImage", () => {
  it("turns a heavy image into a lighter WebP with the matching name", async () => {
    const result = await compressImage(image());
    expect(result.name).toBe("pouso.final.webp");
    expect(result.type).toBe("image/webp");
    expect(result.size).toBe(encodedSize);
    expect(canvases).toMatchObject([{ width: 1920, height: 1080 }]);
    expect(decoded.close).toHaveBeenCalled();
  });

  it("limits the longest side, keeping the proportion", async () => {
    decoded.width = 3840;
    decoded.height = 2160;
    await compressImage(image());
    expect(canvases[0]).toMatchObject({ width: 2560, height: 1440 });
  });

  it("falls back to JPEG on a white background when WebP cannot be written", async () => {
    webpSupported = false;
    const result = await compressImage(image());
    expect(result.name).toBe("pouso.final.jpg");
    expect(result.type).toBe("image/jpeg");
    expect(canvases[1].fill).toBe("#ffffff");
  });

  it.each([
    ["a light image", image(COMPRESS_IMAGES_ABOVE_BYTES)],
    ["a GIF", image(undefined, "a.gif", "image/gif")],
    ["a document", image(undefined, "a.pdf", "application/pdf")],
    ["an image too large to process", image(MAX_COMPRESSIBLE_IMAGE_BYTES + 1)],
    ["an animated PNG", image(undefined, "a.png", "image/png", "\u0089PNG....acTL")],
    ["an animated WebP", image(undefined, "a.webp", "image/webp", "RIFF....WEBPVP8X....ANIM")],
  ])("leaves %s as it is", async (_label, file) => {
    expect(await compressImage(file)).toBe(file);
    expect(canvases).toHaveLength(0);
  });

  it("keeps the original when the new version is not smaller or the image cannot be read", async () => {
    const file = image();
    encodedSize = file.size;
    expect(await compressImage(file)).toBe(file);
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error("corrompida"));
    expect(await compressImage(file)).toBe(file);
  });
});
