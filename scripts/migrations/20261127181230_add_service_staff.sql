-- Who does each service. Both empty/NULL = everyone on the team.
-- staff_roles: team roles that do it (e.g. {'Stylist'}); staff_members: team member names.
-- A team member can do the service if their role is in staff_roles OR their name is in staff_members.
ALTER TABLE services
  ADD COLUMN IF NOT EXISTS staff_roles text[],
  ADD COLUMN IF NOT EXISTS staff_members text[];
