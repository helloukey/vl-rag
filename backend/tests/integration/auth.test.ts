import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { app, createUser, resetDb } from "../helpers.js";

describe("auth", () => {
  beforeEach(resetDb);

  it("signs up, reads the session, signs out", async () => {
    const c = await createUser("Alice@Example.com");
    expect(c.user.email).toBe("alice@example.com");
    expect((await c.get("/auth/me")).body.user.id).toBe(c.user.id);
    expect((await c.post("/auth/logout")).status).toBe(204);
    expect((await c.get("/auth/me")).status).toBe(401);
  });

  it("does not reveal whether an email is taken", async () => {
    await createUser("taken@example.com");
    const res = await request(app)
      .post("/auth/signup")
      .set("X-Requested-With", "fetch")
      .send({ email: "taken@example.com", password: "another-password-1" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("signup_failed");
  });

  it("rejects wrong passwords and unknown emails identically", async () => {
    await createUser("bob@example.com", "the-right-password");
    const wrong = await request(app)
      .post("/auth/login")
      .set("X-Requested-With", "fetch")
      .send({ email: "bob@example.com", password: "the-wrong-password" });
    const unknown = await request(app)
      .post("/auth/login")
      .set("X-Requested-With", "fetch")
      .send({ email: "nobody@example.com", password: "the-wrong-password" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it("requires the CSRF header on state-changing requests", async () => {
    const res = await request(app).post("/auth/login").send({ email: "x@example.com", password: "whatever-123" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("csrf");
  });

  it("requires sign-in for data routes", async () => {
    for (const path of ["/documents", "/conversations", "/passages/00000000-0000-0000-0000-000000000000"]) {
      expect((await request(app).get(path)).status).toBe(401);
    }
  });
});
