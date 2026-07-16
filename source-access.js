// Classify a PDF source before the viewer asks Chrome for host access.
// `file://` is special: Chrome exposes it through the user-controlled
// "Allow access to file URLs" switch, not permissions.request().
export function accessTarget(rawUrl) {
  const url = new URL(rawUrl);
  if (url.protocol === "file:") return { kind: "file" };
  if (url.protocol === "http:" || url.protocol === "https:") {
    return {
      kind: "host",
      pattern: `${url.protocol}//${url.hostname}/*`,
    };
  }
  return { kind: "direct" };
}
