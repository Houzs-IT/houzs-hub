import { count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../db/client";
import { need } from "../../middleware/dev-auth";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";
import { audit } from "../../services/audit";
import { isUniqueViolation } from "../portal/admin";
import { stamp, text, type Body, type Read } from "./billing-shared";

const cards = new Hono<DevApp>();
const chargesTable = schema.charges;
const cardsTable = schema.cards;

function readCard(body: Body, isNew: boolean): Read<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (isNew && !("nickname" in body)) return "Give the card a nickname";
  const errors = [
    text(body, "nickname", out, { required: "Give the card a nickname", max: 60 }),
    ...["bank", "holder", "company", "notes"].map((field) => text(body, field, out)),
  ].filter(Boolean);
  if (errors.length) return errors[0] as string;
  if ("last4" in body) {
    const last4 = typeof body.last4 === "string" ? body.last4.trim() : "";
    if (!/^(\d{4})?$/.test(last4)) return "Last 4 digits: exactly 4 digits, never the full card number";
    out.last4 = last4;
  }
  if ("statementDay" in body) {
    if (body.statementDay === null || body.statementDay === "") out.statementDay = null;
    else {
      const statementDay = Number(body.statementDay);
      if (!Number.isInteger(statementDay) || statementDay < 1 || statementDay > 31) return "Statement day: 1 to 31";
      out.statementDay = statementDay;
    }
  }
  return out;
}

cards.post("/cards", need("billing_edit"), async (c) => {
  const parsedCard = readCard((await c.req.json().catch(() => ({}))) as Body, true);
  if (typeof parsedCard === "string") return c.json({ error: parsedCard }, 400);
  const now = nowIso();
  try {
    const [row] = await c.get("db")
      .insert(cardsTable)
      .values({ ...(parsedCard as object), nickname: parsedCard.nickname as string, createdAt: now, ...stamp(c) })
      .returning();
    await audit(c, { entity: "card", entityId: row.id, action: "create", after: row });
    return c.json({ card: row }, 201);
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A card with that nickname already exists" }, 409);
    throw error;
  }
});

// Renaming a card renames it on its charges too, so they stay attached.
cards.patch("/cards/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Card not found" }, 404);
  const parsedCard = readCard((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedCard === "string") return c.json({ error: parsedCard }, 400);
  try {
    const changed = await c.get("db").transaction(async (tx) => {
      const [old] = await tx.select().from(cardsTable).where(eq(cardsTable.id, id));
      if (!old) return null;
      const [updated] = await tx.update(cardsTable).set({ ...parsedCard, ...stamp(c) }).where(eq(cardsTable.id, id)).returning();
      if (typeof parsedCard.nickname === "string" && parsedCard.nickname !== old.nickname) {
        await tx.update(chargesTable).set({ card: parsedCard.nickname }).where(eq(chargesTable.card, old.nickname));
      }
      return { old, updated };
    });
    if (!changed) return c.json({ error: "Card not found" }, 404);
    await audit(c, { entity: "card", entityId: id, action: "update", before: changed.old, after: changed.updated });
    return c.json({ card: changed.updated });
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A card with that nickname already exists" }, 409);
    throw error;
  }
});

// Refused while any charge still names the card, so no bill is left pointing at nothing.
cards.delete("/cards/:id", need("billing_edit"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Card not found" }, 404);
  const [card] = await db.select().from(cardsTable).where(eq(cardsTable.id, id));
  if (!card) return c.json({ error: "Card not found" }, 404);
  const [{ chargeCount }] = await db.select({ chargeCount: count() }).from(chargesTable).where(eq(chargesTable.card, card.nickname));
  if (chargeCount > 0) return c.json({ error: `${chargeCount} charge(s) still use this card. Move them to another card first.` }, 400);
  await db.delete(cardsTable).where(eq(cardsTable.id, id));
  await audit(c, { entity: "card", entityId: id, action: "delete", before: card });
  return c.json({ ok: true });
});

export default cards;
