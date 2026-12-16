import { Role } from "@prisma/client";
import { notFound } from "next/navigation";
import { requireAccess, requirePermission } from "@/server/access/permissions";
import { canSeeKlymb, scopeForUser, sendableSenders } from "@/server/access/scope";
import { db } from "@/lib/db";

export async function intelligenceAccess(mode: "read" | "edit" | "admin") {
  const user = await (mode === "read" ? requireAccess("campaigns.manage") : requirePermission("campaigns.manage"));
  return assertIntelligenceUser(user, mode);
}

export async function assertIntelligenceUser<T extends { id: string; role: Role }>(user: T, mode: "read" | "edit" | "admin") {
  const scope = await scopeForUser(user.id, user.role);
  if (!canSeeKlymb(scope) || (mode === "admin" && user.role !== Role.ADMIN)) notFound();
  return { user, senders: sendableSenders(scope).filter((sender) => sender.brandKey === "klymb") };
}

export async function reserveIntelligenceAction(userId: string, kind: string, max: number, windowMs: number) {
  const action = `mail_intelligence.rate.${kind}`;
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:${action}`}))`;
    const count = await tx.auditLog.count({
      where: { userId, action, createdAt: { gte: new Date(Date.now() - windowMs) } },
    });
    if (count >= max) throw new Error("Rate limit reached. Try again later.");
    await tx.auditLog.create({ data: { userId, action, result: "success" } });
  });
}
