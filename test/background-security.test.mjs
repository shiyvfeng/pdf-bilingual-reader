import assert from "node:assert/strict";
import test from "node:test";

test("content scripts can only access allowlisted floating-ball state", async () => {
  const originalChrome = globalThis.chrome;
  const state = {
    settings: { apiKey: "secret-key", pdfBall: true, provider: "openai" },
    pdfBallPos: 0.25,
  };
  let accessLevel;
  let onMessage;
  const event = () => ({ addListener() {} });
  globalThis.chrome = {
    storage: {
      local: {
        async setAccessLevel(value) {
          accessLevel = value;
        },
        async get(keys) {
          if (typeof keys === "string") return { [keys]: state[keys] };
          return Object.fromEntries(keys.map((key) => [key, state[key]]));
        },
        async set(value) {
          Object.assign(state, value);
        },
      },
      onChanged: event(),
    },
    runtime: {
      id: "extension-id",
      onMessage: {
        addListener(listener) {
          onMessage = listener;
        },
      },
      onInstalled: event(),
      onStartup: event(),
      getURL(path) {
        return `chrome-extension://extension-id/${path}`;
      },
    },
    permissions: {
      onAdded: event(),
      onRemoved: event(),
    },
  };

  try {
    await import(`../background.js?security-test=${Date.now()}`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(accessLevel, { accessLevel: "TRUSTED_CONTEXTS" });
    assert.equal(typeof onMessage, "function");

    const send = (message, senderId = "extension-id") =>
      new Promise((resolve, reject) => {
        const keepChannel = onMessage(message, { id: senderId }, resolve);
        if (!keepChannel) reject(new Error("message channel was not accepted"));
      });

    const exposed = await send({ type: "pdf-ball:get-state" });
    assert.deepEqual(exposed, { ok: true, pdfBall: true, posRatio: 0.25 });
    assert.equal(Object.hasOwn(exposed, "apiKey"), false);

    await send({ type: "pdf-ball:set-position", posRatio: 2 });
    assert.equal(state.pdfBallPos, 1);

    await send({ type: "pdf-ball:disable" });
    assert.equal(state.settings.pdfBall, false);
    assert.equal(state.settings.apiKey, "secret-key");

    assert.equal(onMessage({ type: "pdf-ball:get-state" }, { id: "other-extension" }, () => {}), false);
  } finally {
    globalThis.chrome = originalChrome;
  }
});
