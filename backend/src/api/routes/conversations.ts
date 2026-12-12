import { Router } from "express";
import { AskBody, NewConversationBody, type Conversation } from "@vl/shared";
import { askLimiter, currentUser, requireUser } from "../../auth/middleware.js";
import { withUser } from "../../db/index.js";
import { answerQuestion, prepareQuestion } from "../../rag/answer.js";
import { loadMessages } from "../../rag/citations.js";
import type { Services } from "../../services.js";
import { NotFoundError, badRequest, idParam } from "../errors.js";


interface ConvRow {
  id: string;
  title: string;
  document_scope: string[] | null;
  created_at: Date;
  updated_at: Date;
}
const toConversation = (r: ConvRow): Conversation => ({
  id: r.id,
  title: r.title,
  documentScope: r.document_scope,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

export function conversationsRouter(services: Services) {
  const r = Router();
  r.use("/conversations", requireUser);

  r.get("/conversations", async (req, res) => {
    const user = currentUser(req);
    const conversations = await withUser(user.id, async (tx) => {
      const { rows } = await tx.query<ConvRow>(
        "SELECT * FROM conversations WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 200",
        [user.id],
      );
      return rows.map(toConversation);
    });
    res.json({ conversations });
  });

  r.post("/conversations", async (req, res) => {
    const user = currentUser(req);
    const parsed = NewConversationBody.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest("invalid_input", "Invalid document selection.");
    const scope = parsed.data.documentScope?.length ? [...new Set(parsed.data.documentScope)] : null;
    const conversation = await withUser(user.id, async (tx) => {
      if (scope) {
        const owned = await tx.query("SELECT id FROM documents WHERE owner_id = $1 AND id = ANY($2::uuid[])", [
          user.id,
          scope,
        ]);
        if (owned.rowCount !== scope.length) throw badRequest("invalid_input", "Invalid document selection.");
      }
      const { rows } = await tx.query<ConvRow>(
        "INSERT INTO conversations (owner_id, document_scope) VALUES ($1, $2) RETURNING *",
        [user.id, scope],
      );
      return toConversation(rows[0]!);
    });
    res.status(201).json({ conversation });
  });

  r.get("/conversations/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    const result = await withUser(user.id, async (tx) => {
      const { rows } = await tx.query<ConvRow>("SELECT * FROM conversations WHERE id = $1 AND owner_id = $2", [
        id,
        user.id,
      ]);
      if (!rows[0]) throw new NotFoundError("Conversation not found");
      return { conversation: toConversation(rows[0]), messages: await loadMessages(tx, id) };
    });
    res.json(result);
  });

  r.delete("/conversations/:id", async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    await withUser(user.id, async (tx) => {
      const del = await tx.query("DELETE FROM conversations WHERE id = $1 AND owner_id = $2", [id, user.id]);
      if (del.rowCount === 0) throw new NotFoundError("Conversation not found");
    });
    res.status(204).end();
  });

  /** Answer stream: Server-Sent Events over the POST response (contracts/api.md). */
  r.post("/conversations/:id/messages", askLimiter, async (req, res) => {
    const user = currentUser(req);
    const id = idParam(req.params.id);
    const parsed = AskBody.safeParse(req.body);
    if (!parsed.success) throw badRequest("invalid_input", "Questions must be 1–2000 characters.");
    const prepared = await prepareQuestion(user.id, id, parsed.data.question);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    send("meta", prepared.meta);
    await answerQuestion(services, prepared, send, abort.signal);
    res.end();
  });

  return r;
}
