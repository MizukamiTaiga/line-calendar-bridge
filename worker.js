// ============================================================
// LINE → GAS 中継用 Cloudflare Worker
// 役割: LINEからのWebhook POSTを受け取り、GASの /exec へ転送し、
//       LINEには常に 200 を返す。
//       （GASは直接だと302リダイレクトを返すため、LINEの検証に通らない）
// ============================================================

const GAS_URL = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec";

export default {
  async fetch(request) {
    if (request.method !== "POST") {
      return new Response("OK", { status: 200 });
    }
    const body = await request.text();
    try {
      await fetch(GAS_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        redirect: "follow",
      });
    } catch (e) {
      // 転送に失敗してもLINEには200を返す（LINEの再送で二重登録になるのを防ぐため）
    }
    return new Response("OK", { status: 200 });
  },
};
