import { execFile } from "node:child_process";
import { withUpload, type Upload } from "./attachments.ts";

type Size = "thumb" | "large";
const formats = new Map([
  ["image/png", "png"], ["image/jpeg", "jpeg"], ["image/jpg", "jpeg"],
  ["image/webp", "webp"], ["image/gif", "gif"], ["image/bmp", "bmp"],
  ["image/heic", "heic"], ["image/avif", "avif"], ["image/tiff", "tiff"],
]);

function resize(bytes: Buffer, format: string, size: Size): Promise<Buffer> {
  const thumb = size === "thumb";
  const args = [
    "-limit", "thread", "1", "-limit", "memory", "384MiB", "-limit", "map", "0",
    "-limit", "disk", "0", "-limit", "width", "24000", "-limit", "height", "24000",
    format + ":-[0]", "-auto-orient", "-thumbnail", thumb ? "168x168>" : "1440x1440>",
    "-strip", "-depth", "8", "-colorspace", "sRGB",
    ...(thumb ? ["png:-"] : ["-background", "white", "-alpha", "remove", "-quality", "88", "jpeg:-"]),
  ];
  return new Promise((resolve, reject) => {
    const child = execFile("magick", args, {
      windowsHide: true, timeout: 10000, encoding: "buffer", maxBuffer: thumb ? 192 * 1024 : 3 * 1024 * 1024,
    }, (error, output) => error ? reject(error) : resolve(output));
    child.stdin?.on("error", reject);
    child.stdin?.end(bytes);
  });
}

// 限制并发解码，避免一次点开多张手机照片时把原图全部读进内存。
let queue = Promise.resolve();
export function preview(home: string, file: Upload, expected: string, size: Size) {
  const format = formats.get(file.mimeType.toLowerCase());
  if (!format || file.role !== "image") return Promise.resolve(null);
  const result = queue.then(() => withUpload(home, file, async (handle, revision) => {
    if (revision !== expected) return null;
    const bytes = await handle.readFile();
    try {
      const image = await resize(bytes, format, size);
      return `data:image/${size === "thumb" ? "png" : "jpeg"};base64,${image.toString("base64")}`;
    } catch {
      if (!["png", "jpeg", "webp", "gif"].includes(format) || bytes.length > 1024 * 1024) return null;
      return `data:image/${format};base64,${bytes.toString("base64")}`;
    }
  }));
  queue = result.then(() => {}, () => {});
  return result;
}
