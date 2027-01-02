export type PdfValue = {
  key: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
};

const pdfKeys = ["key", "filename", "sizeBytes", "sha256"] as const;
const sha256 = /^[a-f0-9]{64}$/;

export function isPdfValue(value: unknown): value is PdfValue {
  if (
    typeof value !== "object" ||
    value === null ||
    Reflect.ownKeys(value).length !== pdfKeys.length ||
    !pdfKeys.every((key) => Object.hasOwn(value, key))
  ) {
    return false;
  }

  const {
    key,
    filename,
    sizeBytes,
    sha256: checksum,
  } = value as Record<(typeof pdfKeys)[number], unknown>;
  return (
    typeof key === "string" &&
    key.trim().length > 0 &&
    typeof filename === "string" &&
    filename.trim().length > 0 &&
    typeof sizeBytes === "number" &&
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes > 0 &&
    typeof checksum === "string" &&
    checksum.length === 64 &&
    sha256.test(checksum)
  );
}
