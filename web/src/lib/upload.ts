import { api } from "./api";
import { w } from "./i18n";

/** What the service takes. */
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** herdr-core passes on 8 MB, but that takes long from a phone. */
const MOST = 4 << 20;
/** Agents shrink larger ones anyway. */
const LONGEST = 3000;

/** What herdr-core passes on. */
const MOST_OF_FILE = 8 << 20;

export const isPicture = (file: File) => file.type.startsWith("image/") && file.type !== "image/svg+xml";

/** The files of a paste, unless it has text: Word and Excel put a picture of the text beside it. */
export function pastedFiles(data: DataTransfer | null): File[] {
  return !data || data.getData("text/plain") ? [] : [...data.files];
}

export const pastedPictures = (data: DataTransfer | null) => pastedFiles(data).filter(isPicture);

async function fitting(picture: Blob): Promise<Blob> {
  if (TYPES.includes(picture.type) && picture.size <= MOST) return picture;
  const bitmap = await createImageBitmap(picture);
  const scale = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d")!;
  // JPEG has no transparency.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error())), "image/jpeg", 0.9));
}

/** Sends a picture to the terminal's machine and returns its path there. */
export async function upload(address: string, picture: Blob): Promise<string> {
  const ready = await fitting(picture).catch(() => picture);
  return (await api.putPicture(address, ready)).path;
}

/** The same for any other file, which keeps its name. */
export async function uploadFile(address: string, file: File): Promise<string> {
  if (file.size > MOST_OF_FILE) throw new Error(w.fileTooLarge);
  return (await api.putFile(address, file)).path;
}
