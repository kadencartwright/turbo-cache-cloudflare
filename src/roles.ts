/**
 * Who may do what.
 *
 * - `reader`: download artifacts, with tokens of their own.
 * - `writer`: also upload artifacts.
 * - `admin`: also manage users, see every token and read the audit log.
 */
export const ROLES = ["admin", "writer", "reader"] as const;
export type Role = (typeof ROLES)[number];

/** What a cache token allows. */
export type Access = "read" | "write";

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && (ROLES as ReadonlyArray<string>).includes(value);

export const isAccess = (value: unknown): value is Access => value === "read" || value === "write";

/** The role a user has when theirs is missing or unknown: the least one. */
export const roleOf = (value: unknown): Role => (isRole(value) ? value : "reader");

export const roleAllows = (role: Role, access: Access) => access === "read" || role !== "reader";

export const isAdmin = (role: Role) => role === "admin";
