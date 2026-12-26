// Stands in for Herdr where the desktop panel's service.js is tested.
export const files: Record<string, string> = {};
export const home = () => "/home/me";
export const readTextFile = async (path: string) => files[path] ?? null;
export const exec = async () => ({ code: 0, stdout: "", stderr: "" });
export const window = () => ({ platform: "linux" });
export const shared = () => undefined;
export const setShared = () => {};
