import { expect, test } from "vitest";
import { PERMISSIONS, type PrivilegeConfig, resolvePrivileges } from "./privileges.ts";

const config: PrivilegeConfig = {
  ownerId: "1",
  moderatorUserIds: ["2"],
  moderatorRoleIds: ["900"],
  moderatorPermissions: ["pin", "poll"],
};

test("the owner may do everything", () => {
  const owner = resolvePrivileges(config, "1", []);
  expect(owner.role).toBe("owner");
  for (const permission of PERMISSIONS) expect(owner.can(permission)).toBe(true);
});

test("a moderator, by user ID or by role, gets only the configured permissions", () => {
  for (const moderator of [
    resolvePrivileges(config, "2", []),
    resolvePrivileges(config, "3", ["100", "900"]),
  ]) {
    expect(moderator.role).toBe("moderator");
    expect(moderator.can("pin")).toBe(true);
    expect(moderator.can("poll")).toBe(true);
    expect(moderator.can("notes")).toBe(false);
    expect(moderator.can("commands")).toBe(false);
    expect(moderator.can("mcp")).toBe(false);
  }
});

test("everyone else gets nothing", () => {
  const member = resolvePrivileges(config, "3", ["100"]);
  expect(member.role).toBeNull();
  for (const permission of PERMISSIONS) expect(member.can(permission)).toBe(false);
});

test("an owner who also holds a moderator role is still the owner", () => {
  expect(resolvePrivileges(config, "1", ["900"]).role).toBe("owner");
});
