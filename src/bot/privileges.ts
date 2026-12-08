/** What a team member may ask the bot to do beyond what every member can. */
export const PERMISSIONS = ["pin", "poll", "notes", "commands", "mcp"] as const;

/**
 * - `pin`: pin and unpin messages
 * - `poll`: create polls
 * - `notes`: tell the bot to save a note in the notes channel
 * - `commands`: use the `/ai` and `/style` slash commands
 * - `mcp`: use the team tools of connected MCP servers
 */
export type Permission = (typeof PERMISSIONS)[number];

export type TeamRole = "owner" | "moderator";

export type Privileges = {
  /** null for a regular member. */
  role: TeamRole | null;
  can(permission: Permission): boolean;
};

export type PrivilegeConfig = {
  ownerId: string;
  moderatorUserIds: string[];
  moderatorRoleIds: string[];
  moderatorPermissions: Permission[];
};

const NONE: Privileges = { role: null, can: () => false };

/**
 * The owner may do everything. A moderator, listed by user ID or holding one of the
 * moderator roles, may do what MODERATOR_PERMISSIONS grants. Everyone else gets nothing.
 */
export function resolvePrivileges(
  config: PrivilegeConfig,
  userId: string,
  roleIds: Iterable<string>,
): Privileges {
  if (userId === config.ownerId) return { role: "owner", can: () => true };
  const roles = new Set(roleIds);
  const isModerator =
    config.moderatorUserIds.includes(userId) ||
    config.moderatorRoleIds.some((roleId) => roles.has(roleId));
  if (!isModerator) return NONE;
  const granted = new Set(config.moderatorPermissions);
  return { role: "moderator", can: (permission) => granted.has(permission) };
}
