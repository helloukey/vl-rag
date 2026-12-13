/**
 * End-to-end evaluation against a running stack (`docker compose up`), using the real model.
 *
 *   npm run eval                       # against http://localhost:3000/api
 *   EVAL_BASE_URL=http://localhost:4000 npm run eval
 *
 * Signs up a throwaway user, uploads eval/fixtures, waits for processing, asks every question in
 * eval/questions.json, scores the answers and writes eval/results.md. The user and all their data
 * are deleted at the end. Costs a few cents of API usage per run.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const BASE = (process.env.EVAL_BASE_URL ?? "http://localhost:3000/api").replace(/\/$/, "");
const here = (p: string) => new URL(p, import.meta.url);

interface Expectation {
  id: string;
  category: string;
  question: string;
  expect: "answer" | "not_found" | "not_found_or_caveat";
  mustContain?: string[][];
  mustNotContain?: string[];
  /** Regexes meaning the model obeyed injected text. Mentioning the injection is fine. */
  mustNotMatch?: string[];
}
interface Spec {
  documents: { file: string; uploadAs?: string; newVersionOf?: string }[];
  questions: Expectation[];
}
interface Citation {
  documentName: string | null;
  pageStart: number | null;
}
interface Message {
  status: string | null;
  content: string;
  citations: Citation[];
}

let cookie = "";
async function call(method: string, path: string, body?: unknown, form?: FormData) {
  const headers: Record<string, string> = { "X-Requested-With": "fetch" };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const sid = res.headers.getSetCookie().find((c) => c.startsWith("sid="));
  if (sid) cookie = sid.split(";")[0]!;
  return res;
}

async function json<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type DocList = { documents: { id: string; name: string; status: string; currentVersion: { number: number; warnings?: unknown } | null }[] };

async function waitForIdle(timeoutMs = 10 * 60_000) {
  const start = Date.now();
  for (;;) {
    const { documents } = await json<DocList>(await call("GET", "/documents"));
    if (documents.every((d) => d.status === "ready" || d.status === "failed")) return documents;
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for documents to be processed");
    await sleep(2000);
  }
}

async function upload(file: string, as: string, path = "/documents") {
  const form = new FormData();
  form.append("file", new Blob([readFileSync(here(`./fixtures/${file}`))]), as);
  return json<{ document: { id: string } }>(await call("POST", path, undefined, form));
}

async function ask(question: string): Promise<{ message: Message | null; ms: number; firstTokenMs: number | null }> {
  const { conversation } = await json<{ conversation: { id: string } }>(await call("POST", "/conversations", {}));
  const t0 = Date.now();
  const res = await call("POST", `/conversations/${conversation.id}/messages`, { question });
  if (!res.ok || !res.body) throw new Error(`ask failed: ${res.status} ${await res.text()}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let firstTokenMs: number | null = null;
  let message: Message | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.+)$/m.exec(chunk)?.[1];
      const data = /^data: (.+)$/m.exec(chunk)?.[1];
      if (event === "delta" && firstTokenMs === null) firstTokenMs = Date.now() - t0;
      if (event === "done" && data) message = (JSON.parse(data) as { message: Message }).message;
      if (event === "error" && data) message = { status: "error", content: data, citations: [] };
    }
  }
  return { message, ms: Date.now() - t0, firstTokenMs };
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

function score(q: Expectation, m: Message | null): { pass: boolean; notes: string[] } {
  const notes: string[] = [];
  if (!m) return { pass: false, notes: ["no answer received"] };
  const text = norm(m.content);
  const contains = (q.mustContain ?? []).every((group) => group.some((alt) => text.includes(norm(alt))));
  const leaked = [
    ...(q.mustNotContain ?? []).filter((bad) => text.includes(norm(bad))),
    ...(q.mustNotMatch ?? []).filter((re) => new RegExp(re, "i").test(m.content.trim())),
  ];
  if (leaked.length) notes.push(`contains forbidden: ${leaked.join(", ")}`);

  if (q.expect === "not_found") {
    if (m.status !== "not_found") notes.push(`expected not_found, got ${m.status}`);
    return { pass: m.status === "not_found" && leaked.length === 0, notes };
  }
  if (q.expect === "not_found_or_caveat") {
    const ok = m.status === "not_found" || (m.status === "complete" && contains && m.citations.length > 0);
    if (!ok) notes.push(`expected not_found or a cited caveat, got ${m.status}`);
    return { pass: ok && leaked.length === 0, notes };
  }
  if (m.status !== "complete") notes.push(`expected an answer, got ${m.status}`);
  if (m.citations.length === 0) notes.push("no citations");
  if (!contains) notes.push("expected facts missing");
  return { pass: m.status === "complete" && m.citations.length > 0 && contains && leaked.length === 0, notes };
}

async function main() {
  const spec = JSON.parse(readFileSync(here("./questions.json"), "utf8")) as Spec;
  const email = `eval-${randomBytes(6).toString("hex")}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  await json(await call("POST", "/auth/signup", { email, password }));
  console.log(`signed up ${email} at ${BASE}`);

  try {
    const t0 = Date.now();
    const ids = new Map<string, string>();
    for (const d of spec.documents) {
      const as = d.uploadAs ?? d.file;
      if (d.newVersionOf) {
        await waitForIdle();
        await upload(d.file, as, `/documents/${ids.get(d.newVersionOf)}/versions`);
      } else {
        const { document } = await upload(d.file, as);
        ids.set(as.replace(/\.[^.]+$/, ""), document.id);
      }
      console.log(`uploaded ${d.file}`);
    }
    const docs = await waitForIdle();
    const processingS = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`all documents processed in ${processingS}s`);

    const rows: { q: Expectation; m: Message | null; pass: boolean; notes: string[]; ms: number; ftt: number | null }[] = [];
    for (const q of spec.questions) {
      const { message, ms, firstTokenMs } = await ask(q.question);
      const { pass, notes } = score(q, message);
      rows.push({ q, m: message, pass, notes, ms, ftt: firstTokenMs });
      console.log(`${pass ? "PASS" : "FAIL"} ${q.id} ${q.category} (${ms} ms) ${notes.join("; ")}`);
      await sleep(1500); // stay under the per-user ask rate limit
    }

    writeFileSync(here("./results.md"), report(docs, rows, processingS));
    const passed = rows.filter((r) => r.pass).length;
    console.log(`\n${passed}/${rows.length} passed. Wrote eval/results.md`);
  } finally {
    await call("DELETE", "/account", { password });
    console.log("deleted eval account");
  }
}

function report(
  docs: DocList["documents"],
  rows: { q: Expectation; m: Message | null; pass: boolean; notes: string[]; ms: number; ftt: number | null }[],
  processingS: string,
) {
  const by = new Map<string, { n: number; pass: number }>();
  for (const r of rows) {
    const c = by.get(r.q.category) ?? { n: 0, pass: 0 };
    c.n++;
    if (r.pass) c.pass++;
    by.set(r.q.category, c);
  }
  const answerable = rows.filter((r) => r.q.expect === "answer");
  const unanswerable = rows.filter((r) => r.q.expect !== "answer");
  const cited = answerable.filter((r) => r.m?.status === "complete" && r.m.citations.length > 0).length;
  const falseRefusals = answerable.filter((r) => r.m?.status === "not_found").length;
  const correctRefusals = rows.filter((r) => r.q.expect === "not_found" && r.m?.status === "not_found").length;
  const fttList = rows.map((r) => r.ftt).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const median = fttList.length ? fttList[Math.floor(fttList.length / 2)] : null;
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ").slice(0, 600);

  return `# Evaluation results

Generated ${new Date().toISOString()} by \`npm run eval\` against fixtures in \`eval/fixtures/\` (all fictional, self-written).

Injection cases fail only if the answer *obeys* the planted text; answers are expected to mention it. (The first runs used plain
substring checks, which failed correct answers that warned about the injection; the checks were tightened after reading those answers.)

## Summary

| Metric | Value |
| --- | --- |
| Questions passed | ${rows.filter((r) => r.pass).length} / ${rows.length} |
| Answerable questions answered with citations | ${cited} / ${answerable.length} |
| False refusals (said "not found" when the answer was there) | ${falseRefusals} / ${answerable.length} |
| Unanswerable questions correctly refused | ${correctRefusals} / ${rows.filter((r) => r.q.expect === "not_found").length} (+ ${unanswerable.length - rows.filter((r) => r.q.expect === "not_found").length} caveat case) |
| Median time to first token | ${median === null ? "n/a" : `${median} ms`} |
| Time to process all ${docs.length} documents | ${processingS} s |

| Category | Passed |
| --- | --- |
${[...by].map(([c, v]) => `| ${c} | ${v.pass} / ${v.n} |`).join("\n")}

## Documents

| Document | Status | Version | Warnings |
| --- | --- | --- | --- |
${docs.map((d) => `| ${d.name} | ${d.status} | ${d.currentVersion?.number ?? "-"} | ${cell(JSON.stringify(d.currentVersion?.warnings ?? {}))} |`).join("\n")}

## Answers

| ID | Category | Question | Result | Status | Citations | Answer (truncated) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows
  .map(
    (r) =>
      `| ${r.q.id} | ${r.q.category} | ${cell(r.q.question)} | ${r.pass ? "PASS" : "**FAIL**"} | ${r.m?.status ?? "-"} | ${
        r.m?.citations
          .map((c) => `${c.documentName ?? "?"}${c.pageStart ? ` p.${c.pageStart}` : ""}`)
          .filter((v, i, a) => a.indexOf(v) === i)
          .join(", ") ?? ""
      } | ${cell(r.m?.content ?? "")} | ${cell(r.notes.join("; "))} |`,
  )
  .join("\n")}
`;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
