import * as Schema from "effect/Schema";

/** An image sbx builds on a provider: where its latest build is. */
export const ImageStatuses = {
  Building: "building",
  Built: "built",
  Failed: "failed",
} as const;

export const ImageStatus = Schema.Literals(Object.values(ImageStatuses));
export type ImageStatus = typeof ImageStatus.Type;
