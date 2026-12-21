// J&J CRM mail (Cloudflare Email Worker "jj-crm-mail").
// Each email sent to the CRM's address is saved, as it came, in the CRM database (binding DB),
// then the CRM is told to read it. The CRM files it on the matching lead or customer and drops the copy.
// This Worker never replies, forwards or sends anything.
const CRM_PING = 'https://crm.jjcoastalcomplete.pro/crm/mail-ping';
const MAX = 1000000; // keep at most about 1 MB of one email (big attachments are cut; the text comes first)

export default {
  async email(message, env, ctx) {
    const reader = message.raw.getReader();
    const parts = []; let n = 0, cut = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > MAX) { parts.push(value.subarray(0, MAX - n)); n = MAX; cut = 1; reader.cancel().catch(() => {}); break; }
      parts.push(value); n += value.length;
    }
    let raw = '';
    for (const p of parts) for (let i = 0; i < p.length; i += 8192) raw += String.fromCharCode.apply(null, p.subarray(i, i + 8192));
    await env.DB.prepare('INSERT INTO mail_inbox (mail_from, rcpt_to, raw, size, cut) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(String(message.from || '').slice(0, 200), String(message.to || '').slice(0, 200), raw, message.rawSize || n, cut).run();
    ctx.waitUntil(fetch(CRM_PING, { method: 'POST' }).catch(() => {}));
  },
};
