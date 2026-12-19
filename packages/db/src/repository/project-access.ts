import { sql } from "drizzle-orm";
import type { Database } from "../client.js";
import { auditLogs, outboxEvents, projectAccessRequests, projectMemberAssignments, projects } from "../schema/tables.js";

export interface StoreProjectAccessRequest {
  readonly id: string;
  readonly projectId: string;
  readonly userId: string;
  readonly memberId: string;
  readonly message: string | null;
  /** Pending requests one person may have; at the cap nothing is stored. */
  readonly maxPending: number;
  readonly audit: { id: string; action: string; ipAddress: string | null; userAgent: string | null };
  readonly event: { type: string; schemaVersion: number; aggregateType: string; actor: object; payload: object };
}

/**
 * Stores an access request with its audit row and outbox event, when the project
 * is in this workspace, the person is not assigned to it, they have no pending
 * request for it and are under the cap. One statement, so every case costs the
 * same queries and the answer cannot tell them apart. True when it stored.
 */
export async function storeProjectAccessRequest(
  executor: Pick<Database, "execute">,
  workspaceId: string,
  input: StoreProjectAccessRequest,
): Promise<boolean> {
  const { audit, event } = input;
  const { rows } = await executor.execute(sql`
    WITH stored AS (
      INSERT INTO ${projectAccessRequests} (id, workspace_id, project_id, user_id, message, event_seq)
      SELECT ${input.id}::text, p.workspace_id, p.id, ${input.userId}::text, ${input.message}::text, 1
      FROM ${projects} p
      WHERE p.workspace_id = ${workspaceId} AND p.id = ${input.projectId}
        AND NOT EXISTS (
          SELECT 1 FROM ${projectMemberAssignments} a
          WHERE a.workspace_id = p.workspace_id AND a.project_id = p.id AND a.member_id = ${input.memberId}
        )
        AND (
          SELECT count(*) FROM ${projectAccessRequests} r
          WHERE r.workspace_id = p.workspace_id AND r.user_id = ${input.userId} AND r.status = 'pending'
        ) < ${input.maxPending}
      ON CONFLICT (workspace_id, project_id, user_id) WHERE status = 'pending' DO NOTHING
      RETURNING id, workspace_id, project_id
    ), audited AS (
      INSERT INTO ${auditLogs}
        (id, workspace_id, actor_user_id, action, target_type, target_id, ip_address, user_agent, metadata)
      SELECT ${audit.id}::text, s.workspace_id, ${input.userId}::text, ${audit.action}::text, 'project', s.project_id,
             ${audit.ipAddress}::text, ${audit.userAgent}::text, jsonb_build_object('requestId', s.id)
      FROM stored s
    )
    INSERT INTO ${outboxEvents}
      (workspace_id, type, schema_version, aggregate_type, aggregate_id, aggregate_seq, actor, payload)
    SELECT s.workspace_id, ${event.type}::text, ${event.schemaVersion}::int, ${event.aggregateType}::text, s.id, 1,
           ${JSON.stringify(event.actor)}::jsonb, ${JSON.stringify(event.payload)}::jsonb
    FROM stored s
    RETURNING id
  `);
  return rows.length > 0;
}
