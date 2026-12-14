-- A5.3a (ARCHITECTURE §5.8): `workspace_members.permission_epoch` moves whenever
-- a member's access changes, whichever code path made the change (app routes,
-- Better Auth organization endpoints, foreign-key cascades).
-- Both functions run as the invoker: `app_runtime` needs UPDATE on
-- `workspace_members`, which 0013 grants.
CREATE FUNCTION bump_permission_epoch_on_member_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.permission_epoch := OLD.permission_epoch + 1;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER workspace_members_permission_epoch
  BEFORE UPDATE OF role, client_id ON workspace_members
  FOR EACH ROW EXECUTE FUNCTION bump_permission_epoch_on_member_change();
--> statement-breakpoint
-- A removed member has no row left to update; the loader already gives them nothing.
CREATE FUNCTION bump_permission_epoch_on_grant_removal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE workspace_members
     SET permission_epoch = permission_epoch + 1
   WHERE id = OLD.member_id AND workspace_id = OLD.workspace_id;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER project_member_assignments_permission_epoch
  AFTER DELETE ON project_member_assignments
  FOR EACH ROW EXECUTE FUNCTION bump_permission_epoch_on_grant_removal();
--> statement-breakpoint
CREATE TRIGGER client_project_access_permission_epoch
  AFTER DELETE ON client_project_access
  FOR EACH ROW EXECUTE FUNCTION bump_permission_epoch_on_grant_removal();
