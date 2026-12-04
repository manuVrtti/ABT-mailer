"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ContactListKind, ContactSource, ListOverrideMode, Role } from "@prisma/client";
import Papa from "papaparse";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth/session";
import { parseEmailList } from "@/lib/email-list";
import { detectColumns, extractContact, isHeaderless, type ExtractedContact } from "@/lib/csv-columns";

import { CONTACT_LIST_COLORS as LIST_COLORS } from "./_constants";
import { requirePermission } from "@/server/access/permissions";

const createListSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  color: z.enum(LIST_COLORS),
});

export async function createList(formData: FormData) {
  const user = await requirePermission("contacts.manage");
  const parsed = createListSchema.parse({
    name: String(formData.get("name") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim() || undefined,
    color: String(formData.get("color") ?? "emerald"),
  });
  const list = await db.contactList.create({
    data: { name: parsed.name, description: parsed.description, color: parsed.color },
  });
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "list.create",
      resource: `list:${list.id}`,
      metadata: { name: parsed.name },
      result: "success",
    },
  });
  revalidatePath("/marketing/contacts/lists");
  redirect(`/marketing/contacts/lists/${list.id}`);
}

export async function updateList(formData: FormData) {
  const user = await requirePermission("contacts.manage");
  const id = String(formData.get("id") ?? "");
  const parsed = createListSchema.parse({
    name: String(formData.get("name") ?? "").trim(),
    description: String(formData.get("description") ?? "").trim() || undefined,
    color: String(formData.get("color") ?? "emerald"),
  });
  await db.contactList.update({
    where: { id },
    data: { name: parsed.name, description: parsed.description, color: parsed.color },
  });
  await db.auditLog.create({
    data: { userId: user.id, action: "list.update", resource: `list:${id}`, result: "success" },
  });
  revalidatePath("/marketing/contacts/lists");
  revalidatePath(`/marketing/contacts/lists/${id}`);
}

export async function deleteList(id: string) {
  const user = await requirePermission("contacts.manage");
  await db.contactList.delete({ where: { id } });
  await db.auditLog.create({
    data: { userId: user.id, action: "list.delete", resource: `list:${id}`, result: "success" },
  });
  revalidatePath("/marketing/contacts/lists");
  redirect("/marketing/contacts/lists");
}

export type AddMembersResult = {
  added: number;
  alreadyInList: number;
  /** Valid emails with no contact yet — the UI asks for their details. */
  missing: string[];
  invalid: string[];
};

/**
 * Bulk add contacts to a list by email address. Existing contacts are added
 * straight away; emails with no contact come back in `missing` so the user
 * can fill in their name and create them with `createAndAddMembers`.
 */
export async function addMembersByEmail(listId: string, rawEmails: string): Promise<AddMembersResult> {
  const user = await requirePermission("contacts.manage");
  const { valid: emails, invalid } = parseEmailList(rawEmails);
  if (emails.length === 0) return { added: 0, alreadyInList: 0, missing: [], invalid };
  const contacts = await db.marketingContact.findMany({
    where: { email: { in: emails } },
    select: { id: true, email: true },
  });
  const found = new Set(contacts.map((c) => c.email));
  const missing = emails.filter((e) => !found.has(e));
  let added = 0;
  if (contacts.length > 0) {
    const res = await db.contactListMember.createMany({
      data: contacts.map((c) => ({ contactId: c.id, listId })),
      skipDuplicates: true,
    });
    added = res.count;
  }
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "list.add_members",
      resource: `list:${listId}`,
      metadata: { attempted: emails.length, added, missing: missing.length, invalid: invalid.length },
      result: "success",
    },
  });
  revalidatePath(`/marketing/contacts/lists/${listId}`);
  return { added, alreadyInList: contacts.length - added, missing, invalid };
}

const newMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  firstName: z.string().trim().min(1, "First name is required").max(120),
  lastName: z.string().trim().max(120).optional(),
});

export type NewMemberInput = z.input<typeof newMemberSchema>;

/**
 * Create contacts the user filled in by hand (source MANUAL) and add them to
 * the list. If one was created in the meantime, its name is filled in only
 * where it was blank.
 */
export async function createAndAddMembers(
  listId: string,
  people: NewMemberInput[],
): Promise<{ ok: true; created: number; added: number } | { ok: false; error: string }> {
  const user = await requirePermission("contacts.manage");
  const parsed = z.array(newMemberSchema).min(1).max(500).safeParse(people);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
  const list = await db.contactList.findUnique({ where: { id: listId }, select: { id: true } });
  if (!list) return { ok: false, error: "List not found." };

  const rows = parsed.data.map((p) => ({ ...p, lastName: p.lastName || undefined }));
  const created = await db.marketingContact.createMany({
    data: rows.map((p) => ({ ...p, source: ContactSource.MANUAL })),
    skipDuplicates: true,
  });
  const contacts = await db.marketingContact.findMany({
    where: { email: { in: rows.map((p) => p.email) } },
    select: { id: true, email: true, firstName: true, lastName: true },
  });
  const byEmail = new Map(rows.map((p) => [p.email, p]));
  for (const c of contacts) {
    const p = byEmail.get(c.email)!;
    if ((!c.firstName && p.firstName) || (!c.lastName && p.lastName)) {
      await db.marketingContact.update({
        where: { id: c.id },
        data: { firstName: c.firstName || p.firstName, lastName: c.lastName || p.lastName },
      });
    }
  }
  const added = await db.contactListMember.createMany({
    data: contacts.map((c) => ({ contactId: c.id, listId })),
    skipDuplicates: true,
  });
  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "list.create_members",
      resource: `list:${listId}`,
      metadata: { created: created.count, added: added.count },
      result: "success",
    },
  });
  revalidatePath(`/marketing/contacts/lists/${listId}`);
  revalidatePath("/marketing/contacts/lists");
  revalidatePath("/marketing/contacts");
  return { ok: true, created: created.count, added: added.count };
}

export type ListImportResult =
  | {
      ok: true;
      rows: number;
      created: number;
      updated: number;
      addedToList: number;
      alreadyInList: number;
      invalid: number;
      duplicates: number;
    }
  | { ok: false; error: string };

const MAX_LIST_CSV_BYTES = 10 * 1024 * 1024;

/**
 * Brevo-style "import contacts into this list": parse the CSV, auto-detect
 * the email + name columns, upsert every contact, then add them all to the
 * list. Existing contacts keep their data unless the CSV provides a value.
 */
export async function importCsvToList(formData: FormData): Promise<ListImportResult> {
  const user = await requirePermission("contacts.manage");
  const listId = String(formData.get("listId") ?? "");
  const file = formData.get("file");
  if (!listId) return { ok: false, error: "Missing list." };
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a CSV file first." };
  if (file.size > MAX_LIST_CSV_BYTES) return { ok: false, error: "File is larger than 10 MB." };

  const list = await db.contactList.findUnique({ where: { id: listId }, select: { id: true } });
  if (!list) return { ok: false, error: "List not found." };

  const parsed = Papa.parse<string[]>((await file.text()).replace(/^﻿/, ""), { skipEmptyLines: "greedy" });
  const rows = parsed.data.filter((r) => r.some((c) => c?.trim()));
  if (rows.length === 0) return { ok: false, error: "The CSV is empty." };

  const headerless = isHeaderless(rows[0]!);
  const header = headerless ? [] : rows[0]!;
  const dataRows = headerless ? rows : rows.slice(1);
  const mapping = detectColumns(header, dataRows.slice(0, 50));
  if (mapping.email === undefined) {
    return { ok: false, error: "Couldn't find an email column. Add a header named “email”." };
  }

  const byEmail = new Map<string, ExtractedContact>();
  let invalid = 0;
  let duplicates = 0;
  for (const row of dataRows) {
    const c = extractContact(row, mapping);
    if (!c) {
      invalid++;
      continue;
    }
    if (byEmail.has(c.email)) duplicates++;
    byEmail.set(c.email, { ...byEmail.get(c.email), ...stripUndefined(c) } as ExtractedContact);
  }
  const contacts = [...byEmail.values()];
  const emails = contacts.map((c) => c.email);

  let created = 0;
  let updated = 0;
  const CHUNK = 500;
  for (let i = 0; i < contacts.length; i += CHUNK) {
    const chunk = contacts.slice(i, i + CHUNK);
    const existing = await db.marketingContact.findMany({
      where: { email: { in: chunk.map((c) => c.email) } },
      select: { email: true },
    });
    const existingSet = new Set(existing.map((e) => e.email));

    const fresh = chunk.filter((c) => !existingSet.has(c.email));
    if (fresh.length > 0) {
      const res = await db.marketingContact.createMany({
        data: fresh.map((c) => ({ ...c, source: ContactSource.IMPORT })),
        skipDuplicates: true,
      });
      created += res.count;
    }

    const toUpdate = chunk.filter((c) => existingSet.has(c.email) && Object.keys(stripUndefined(c)).length > 1);
    if (toUpdate.length > 0) {
      // One UPDATE for the whole chunk — per-row updates took >60s for a few
      // thousand existing contacts and timed the request out. Blank CSV cells
      // keep the stored value.
      const payload = JSON.stringify(
        toUpdate.map((c) => {
          const f = stripUndefined(c);
          return {
            email: c.email,
            first_name: f.firstName ?? null,
            last_name: f.lastName ?? null,
            phone: f.phone ?? null,
            college: f.college ?? null,
            branch: f.branch ?? null,
            year: f.year ?? null,
          };
        }),
      );
      await db.$executeRaw`
        UPDATE marketing_contacts AS m SET
          first_name = COALESCE(v.first_name, m.first_name),
          last_name  = COALESCE(v.last_name, m.last_name),
          phone      = COALESCE(v.phone, m.phone),
          college    = COALESCE(v.college, m.college),
          branch     = COALESCE(v.branch, m.branch),
          "year"     = COALESCE(v."year", m."year"),
          updated_at = now()
        FROM jsonb_to_recordset(${payload}::jsonb)
          AS v(email text, first_name text, last_name text, phone text, college text, branch text, "year" text)
        WHERE m.email = v.email`;
    }
    updated += toUpdate.length;
  }

  let addedToList = 0;
  for (let i = 0; i < emails.length; i += CHUNK) {
    const ids = await db.marketingContact.findMany({
      where: { email: { in: emails.slice(i, i + CHUNK) } },
      select: { id: true },
    });
    const res = await db.contactListMember.createMany({
      data: ids.map(({ id }) => ({ contactId: id, listId })),
      skipDuplicates: true,
    });
    addedToList += res.count;
  }

  await db.auditLog.create({
    data: {
      userId: user.id,
      action: "list.import_csv",
      resource: `list:${listId}`,
      metadata: { filename: file.name, rows: dataRows.length, created, updated, addedToList, invalid, duplicates },
      result: "success",
    },
  });
  revalidatePath(`/marketing/contacts/lists/${listId}`);
  revalidatePath("/marketing/contacts/lists");
  revalidatePath("/marketing/contacts");

  return {
    ok: true,
    rows: dataRows.length,
    created,
    updated,
    addedToList,
    alreadyInList: contacts.length - addedToList,
    invalid,
    duplicates,
  };
}

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as Partial<T>;
}

export async function removeMember(listId: string, contactId: string) {
  const user = await requirePermission("contacts.manage");
  const list = await db.contactList.findUnique({ where: { id: listId }, select: { kind: true } });
  // On a Klymb list the next refresh would add them straight back, so the
  // removal is remembered as an "always exclude" for their address.
  if (list?.kind === ContactListKind.KLYMB) {
    const contact = await db.marketingContact.findUnique({ where: { id: contactId }, select: { email: true } });
    if (contact) {
      await db.contactListOverride.upsert({
        where: { listId_email: { listId, email: contact.email } },
        create: { listId, email: contact.email, mode: ListOverrideMode.EXCLUDE },
        update: { mode: ListOverrideMode.EXCLUDE },
      });
      await db.auditLog.create({
        data: { userId: user.id, action: "list.klymb_exclude", resource: `list:${listId}`, metadata: { count: 1 }, result: "success" },
      });
    }
  }
  await db.contactListMember.deleteMany({ where: { contactId, listId } });
  revalidatePath(`/marketing/contacts/lists/${listId}`);
}

// CONTACT_LIST_COLORS is re-exported from ./_constants — do not re-export from
// this "use server" module (Next.js server-action files may only export async
// functions).
