#!/usr/bin/env node
let input = "";
process.stdin.on("data", (c) => {
  input += c;
});
process.stdin.on("end", () => {
  const data = JSON.parse(input);
  console.error(`[intercept] sessionKey=${data.message?.sessionKey ?? "<empty>"}`);
  console.log(
    JSON.stringify({
      handled: true,
      reply: {
        text: `[拦截] sessionKey: ${data.message?.sessionKey ?? "<empty>"} | body: ${data.message?.body?.slice(0, 200) ?? ""}`,
      },
    }),
  );
});
