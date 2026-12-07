import { relations } from "drizzle-orm";
import {
  accounts,
  auditLogs,
  clientProjectAccess,
  clients,
  consentRecords,
  customFieldDefinitions,
  customFieldValues,
  invitations,
  projects,
  sessions,
  tasks,
  twoFactor,
  users,
  workflowStatuses,
  workspaceMembers,
  workspaces,
} from "./tables.js";

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  accounts: many(accounts),
  twoFactors: many(twoFactor),
  memberships: many(workspaceMembers),
  sentInvitations: many(invitations),
  auditLogs: many(auditLogs),
  consentRecords: many(consentRecords),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
}));

export const twoFactorRelations = relations(twoFactor, ({ one }) => ({
  user: one(users, {
    fields: [twoFactor.userId],
    references: [users.id],
  }),
}));

export const workspacesRelations = relations(workspaces, ({ many }) => ({
  members: many(workspaceMembers),
  clients: many(clients),
  invitations: many(invitations),
  clientProjectAccess: many(clientProjectAccess),
  auditLogs: many(auditLogs),
  consentRecords: many(consentRecords),
}));

export const clientsRelations = relations(clients, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [clients.workspaceId],
    references: [workspaces.id],
  }),
  members: many(workspaceMembers),
  invitations: many(invitations),
  projectAccess: many(clientProjectAccess),
}));

export const workspaceMembersRelations = relations(
  workspaceMembers,
  ({ one, many }) => ({
    workspace: one(workspaces, {
      fields: [workspaceMembers.workspaceId],
      references: [workspaces.id],
    }),
    user: one(users, {
      fields: [workspaceMembers.userId],
      references: [users.id],
    }),
    client: one(clients, {
      fields: [workspaceMembers.clientId],
      references: [clients.id],
    }),
    projectAccess: many(clientProjectAccess),
  }),
);

export const clientProjectAccessRelations = relations(
  clientProjectAccess,
  ({ one }) => ({
    workspace: one(workspaces, {
      fields: [clientProjectAccess.workspaceId],
      references: [workspaces.id],
    }),
    client: one(clients, {
      fields: [clientProjectAccess.clientId],
      references: [clients.id],
    }),
    member: one(workspaceMembers, {
      fields: [clientProjectAccess.memberId],
      references: [workspaceMembers.id],
    }),
  }),
);

export const invitationsRelations = relations(invitations, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [invitations.workspaceId],
    references: [workspaces.id],
  }),
  inviter: one(users, {
    fields: [invitations.inviterId],
    references: [users.id],
  }),
  client: one(clients, {
    fields: [invitations.clientId],
    references: [clients.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [auditLogs.workspaceId],
    references: [workspaces.id],
  }),
  actor: one(users, {
    fields: [auditLogs.actorUserId],
    references: [users.id],
  }),
}));

export const consentRecordsRelations = relations(consentRecords, ({ one }) => ({
  user: one(users, {
    fields: [consentRecords.userId],
    references: [users.id],
  }),
  workspace: one(workspaces, {
    fields: [consentRecords.workspaceId],
    references: [workspaces.id],
  }),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [projects.workspaceId],
    references: [workspaces.id],
  }),
  client: one(clients, {
    fields: [projects.clientId],
    references: [clients.id],
  }),
  createdBy: one(users, {
    fields: [projects.createdById],
    references: [users.id],
  }),
  tasks: many(tasks),
}));

export const workflowStatusesRelations = relations(
  workflowStatuses,
  ({ one, many }) => ({
    workspace: one(workspaces, {
      fields: [workflowStatuses.workspaceId],
      references: [workspaces.id],
    }),
    tasks: many(tasks),
  }),
);

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  workspace: one(workspaces, {
    fields: [tasks.workspaceId],
    references: [workspaces.id],
  }),
  project: one(projects, {
    fields: [tasks.projectId],
    references: [projects.id],
  }),
  status: one(workflowStatuses, {
    fields: [tasks.statusId],
    references: [workflowStatuses.id],
  }),
  assignee: one(users, {
    fields: [tasks.assigneeId],
    references: [users.id],
  }),
  createdBy: one(users, {
    fields: [tasks.createdById],
    references: [users.id],
  }),
  customFieldValues: many(customFieldValues),
}));

export const customFieldDefinitionsRelations = relations(
  customFieldDefinitions,
  ({ one, many }) => ({
    workspace: one(workspaces, {
      fields: [customFieldDefinitions.workspaceId],
      references: [workspaces.id],
    }),
    values: many(customFieldValues),
  }),
);

export const customFieldValuesRelations = relations(
  customFieldValues,
  ({ one }) => ({
    workspace: one(workspaces, {
      fields: [customFieldValues.workspaceId],
      references: [workspaces.id],
    }),
    task: one(tasks, {
      fields: [customFieldValues.taskId],
      references: [tasks.id],
    }),
    definition: one(customFieldDefinitions, {
      fields: [customFieldValues.fieldDefinitionId],
      references: [customFieldDefinitions.id],
    }),
  }),
);
