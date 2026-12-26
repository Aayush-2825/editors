"use client";

import * as React from "react";
import {
  defaultEmploymentTypeForRole,
  TENANT_ROLES,
  type EmploymentType,
  type TenantRole,
} from "@repo/shared";
import { Field, Select } from "@/components/ui";
import type { WorkspaceClientRow } from "@/lib/api-client";
import { roleLabel } from "@/lib/role-label";
import { CLIENTS_CUT, type FetchedList } from "@/lib/use-cursor-list";
import { ProjectPicker } from "./project-picker";
import { EMPLOYMENT_LABEL, isPrivileged, STAFF_EMPLOYMENT } from "./team-copy";

export interface Membership {
  role: TenantRole;
  employmentType: EmploymentType;
  clientId: string;
  projectIds: string[];
}

export type Clients = Pick<FetchedList<unknown, WorkspaceClientRow>, "items" | "truncated"> | undefined;

/** A client reviewer is one of a client; everybody else is of none. */
export const clientProblem = ({ role, clientId }: Pick<Membership, "role" | "clientId">) =>
  role !== "client_reviewer" || clientId !== "" ? null : "Choose the client this person reviews for.";

/** What the server takes: a client and projects only for the role that has them. */
export const membershipBody = ({ role, employmentType, clientId, projectIds }: Membership) =>
  role === "client_reviewer" ? { role, employmentType, clientId, projectIds } : { role, employmentType };

/** Role, then what that role needs: how someone is employed, or whose client they are and what they see. */
export function MembershipFields({
  value,
  onChange,
  clients,
  canGrantPrivileged,
  problem,
}: {
  value: Membership;
  onChange: (value: Membership) => void;
  clients: Clients;
  canGrantPrivileged: boolean;
  /** Why the client was refused. */
  problem?: string | null;
}) {
  const roles = TENANT_ROLES.filter((role) => canGrantPrivileged || !isPrivileged(role));
  const isClient = value.role === "client_reviewer";
  return (
    <>
      <Field label="Role">
        {(id) => (
          <Select
            id={id}
            value={value.role}
            onChange={(event) => {
              const role = event.target.value as TenantRole;
              onChange({ ...value, role, employmentType: defaultEmploymentTypeForRole(role) });
            }}
          >
            {roles.map((role) => (
              <option key={role} value={role}>
                {roleLabel(role)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {isClient ? (
        <>
          <Field label="Client" error={problem}>
            {(id, invalid) => (
              <Select id={id} {...invalid} value={value.clientId} onChange={(event) => onChange({ ...value, clientId: event.target.value, projectIds: [] })}>
                <option value="" disabled>
                  Choose a client
                </option>
                {clients?.items.map((client) => (
                  <option key={client.id} value={client.id}>
                    {client.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {clients?.items.length === 0 ? (
            <p className="text-caption text-fg-muted">There is no client yet. Create one with New client first.</p>
          ) : null}
          {clients?.truncated ? <p className="text-caption text-fg-muted">{CLIENTS_CUT}</p> : null}
          {value.clientId ? (
            <ProjectPicker
              clientId={value.clientId}
              value={value.projectIds}
              onChange={(projectIds) => onChange({ ...value, projectIds })}
            />
          ) : null}
        </>
      ) : (
        <Field label="Type">
          {(id) => (
            <Select
              id={id}
              value={value.employmentType}
              onChange={(event) => onChange({ ...value, employmentType: event.target.value as EmploymentType })}
            >
              {STAFF_EMPLOYMENT.map((type) => (
                <option key={type} value={type}>
                  {EMPLOYMENT_LABEL[type]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </>
  );
}
