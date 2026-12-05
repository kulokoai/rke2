export type UserRole = "admin" | "superuser" | "user";

export interface AdminUserRecord {
  id: string;
  username: string;
  role: UserRole;
  createdAt: string;
  disabledAt: string | null;
}

async function parseOrThrow(response: Response) {
  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Request failed (${response.status}): ${details}`);
  }
  return response.json();
}

export async function listAdminUsers(): Promise<AdminUserRecord[]> {
  const response = await fetch("/api/admin/users", { cache: "no-store" });
  return parseOrThrow(response);
}

export async function createAdminUser(input: {
  username: string;
  password: string;
  role: UserRole;
}) {
  const response = await fetch("/api/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  return parseOrThrow(response);
}

export async function updateAdminUser(
  id: string,
  input: Partial<{
    username: string;
    role: UserRole;
    disabled: boolean;
  }>
) {
  const response = await fetch(`/api/admin/users/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
  return parseOrThrow(response);
}

export async function deleteAdminUser(id: string) {
  const response = await fetch(`/api/admin/users/${id}`, {
    method: "DELETE"
  });
  return parseOrThrow(response);
}
