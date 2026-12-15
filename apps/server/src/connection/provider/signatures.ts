import * as Crypto from "node:crypto";

/** Constant time, so it leaks nothing about the expected signature. */
export const sameSignature = (supplied: string, expected: string) => {
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return (
    suppliedBytes.length === expectedBytes.length &&
    Crypto.timingSafeEqual(suppliedBytes, expectedBytes)
  );
};

export const newSigningSecret = () => Crypto.randomBytes(32).toString("hex");
