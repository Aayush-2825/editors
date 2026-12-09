"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowRightIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { BrandMark } from "@repo/ui";
import styles from "./marketing-landing.module.css";

type WorkflowStage = "brief" | "edit" | "review" | "delivery";
type Capability =
  | "projects"
  | "review"
  | "team"
  | "scripts"
  | "portal"
  | "billing";
type BuyingRoute = "pilot" | "agency" | "enterprise";
type AudienceRole = "owner" | "manager" | "editor" | "scriptwriter" | "client";

const workflowStages: Array<{ id: WorkflowStage; label: string }> = [
  { id: "brief", label: "Brief" },
  { id: "edit", label: "Edit" },
  { id: "review", label: "Client review" },
  { id: "delivery", label: "Delivery" },
];

const stageDescriptions: Record<WorkflowStage, string> = {
  brief: "A brief, owner, due date, and deliverables start on the same project.",
  edit: "Assignments and task status make the next edit clear to the team.",
  review: "Client feedback stays attached to the exact video version and timecode.",
  delivery: "Approval and client-visible delivery stay connected to the project.",
};

const capabilities: Array<{
  id: Capability;
  label: string;
  title: string;
  description: string;
  details: string[];
}> = [
  {
    id: "projects",
    label: "Projects and tasks",
    title: "Keep each deliverable on the project it belongs to.",
    description:
      "Briefs, owners, deadlines, task status, and deliverables stay together from kickoff to handoff.",
    details: ["Project boards and lists", "Deadlines and status workflows", "Role-scoped assignments"],
  },
  {
    id: "review",
    label: "Video review",
    title: "Make feedback specific to the cut.",
    description:
      "Review versioned video previews, leave timestamped notes, request changes, and record approval.",
    details: ["Version history", "Time-based comments and annotations", "Share links and approvals"],
  },
  {
    id: "team",
    label: "Team workflows",
    title: "Give every role a clear next step.",
    description:
      "Workload views, project assignments, activity, chat, and notifications help teams coordinate.",
    details: ["Role-based access", "Workload and review queues", "Workspace chat and activity"],
  },
  {
    id: "scripts",
    label: "Scripts and resources",
    title: "Keep the thinking close to production.",
    description:
      "Draft scripts together, discuss changes, and keep editing resources and studio guides in reach.",
    details: ["Collaborative scripts", "Comments and approvals", "Resource library and guides"],
  },
  {
    id: "portal",
    label: "Client portal",
    title: "Give clients a focused view of their work.",
    description:
      "Invited client reviewers see their projects and client-visible videos without internal studio details.",
    details: ["Project progress", "Video review and feedback", "Approval history"],
  },
  {
    id: "billing",
    label: "Billing and payouts",
    title: "Keep agency operations visible.",
    description:
      "Owners can manage workspace billing while editors can review earnings and request payouts.",
    details: ["Storage usage and invoices", "Editor payout requests", "Owner-managed settlement records"],
  },
];

const audienceRoles: Array<{
  id: AudienceRole;
  label: string;
  title: string;
  description: string;
}> = [
  {
    id: "owner",
    label: "Agency owner",
    title: "See what needs your decision.",
    description:
      "Review payout requests, overdue work, team workload, and workspace billing from one agency view.",
  },
  {
    id: "manager",
    label: "Project manager",
    title: "Find the work most likely to slip.",
    description:
      "Track due dates, review queues, editor workload, and client change requests across projects.",
  },
  {
    id: "editor",
    label: "Editor",
    title: "Open the next task with its context.",
    description:
      "See assigned work, revision notes, due dates, and your payout request history.",
  },
  {
    id: "scriptwriter",
    label: "Scriptwriter",
    title: "Keep the next draft moving.",
    description:
      "Work from assigned script tasks and collaborate on drafts, comments, and approvals.",
  },
  {
    id: "client",
    label: "Client reviewer",
    title: "Review the cut without the studio noise.",
    description:
      "Open client-visible versions, leave time-based feedback, and approve or request changes.",
  },
];

const buyingRoutes: Array<{
  id: BuyingRoute;
  label: string;
  title: string;
  description: string;
  action: string;
}> = [
  {
    id: "pilot",
    label: "Pilot",
    title: "Start with a focused pilot.",
    description:
      "For an agency validating its workflow with a small set of active projects. Setup and invoicing are coordinated directly.",
    action: "Discuss a pilot",
  },
  {
    id: "agency",
    label: "Agency",
    title: "Fit the workspace to your team.",
    description:
      "Talk through your editors, client review process, storage needs, and how the team hands work off.",
    action: "Request an agency demo",
  },
  {
    id: "enterprise",
    label: "Enterprise",
    title: "Plan a broader rollout.",
    description:
      "Review team structure, client access, workspace needs, and billing with a Codec Studio representative.",
    action: "Discuss enterprise",
  },
];

function isBuyingRoute(value: string): value is BuyingRoute {
  return buyingRoutes.some((route) => route.id === value);
}

export function MarketingLanding() {
  const [activeStage, setActiveStage] = useState<WorkflowStage>("review");
  const [activeCapability, setActiveCapability] =
    useState<Capability>("review");
  const [activeRole, setActiveRole] = useState<AudienceRole>("owner");
  const [buyingRoute, setBuyingRoute] = useState<BuyingRoute>("agency");
  const [requestDraft, setRequestDraft] = useState("");
  const [copyStatus, setCopyStatus] = useState("");

  const selectedCapability = capabilities.find(
    (item) => item.id === activeCapability,
  );
  const selectedRole = audienceRoles.find((item) => item.id === activeRole);
  const selectedBuyingRoute = buyingRoutes.find(
    (item) => item.id === buyingRoute,
  );

  if (!selectedCapability || !selectedRole || !selectedBuyingRoute) {
    throw new Error("The selected landing-page option is not available.");
  }

  function prepareRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const requestRoute = buyingRoutes.find((route) => route.id === buyingRoute);
    if (!requestRoute) {
      throw new Error("The selected buying route is not available.");
    }

    const name = String(formData.get("name") ?? "").trim();
    const email = String(formData.get("email") ?? "").trim();
    const agency = String(formData.get("agency") ?? "").trim();
    const teamSize = String(formData.get("teamSize") ?? "").trim();

    setRequestDraft(
      [
        "Codec Studio demo request",
        `Buying route: ${requestRoute.label}`,
        `Name: ${name}`,
        `Work email: ${email}`,
        `Agency: ${agency}`,
        `Team size: ${teamSize}`,
      ].join("\n"),
    );
    setCopyStatus("");
  }

  async function copyRequestDraft() {
    if (!navigator.clipboard?.writeText) {
      setCopyStatus(
        "Clipboard access is unavailable. Select the draft text and copy it manually.",
      );
      return;
    }

    try {
      await navigator.clipboard.writeText(requestDraft);
      setCopyStatus("Request draft copied. No email has been sent.");
    } catch {
      setCopyStatus(
        "The draft could not be copied. Select the draft text and copy it manually.",
      );
    }
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/" aria-label="Codec Studio home">
            <span className={styles.brandIcon}>
              <BrandMark className={styles.brandMark} />
            </span>
            <span>Codec Studio</span>
          </Link>
          <nav className={styles.navigation} aria-label="Main navigation">
            <a href="#workflow">How it works</a>
            <a href="#product">Product</a>
            <a href="#plans">Plans</a>
          </nav>
          <div className={styles.headerActions}>
            <Link className={styles.signIn} href="/sign-in">
              Sign in
            </Link>
            <a className={styles.primaryButton} href="#demo">
              Request a demo
              <ArrowRightIcon aria-hidden="true" size={16} />
            </a>
          </div>
        </div>
      </header>

      <div className={styles.content}>
        <section className={styles.hero} aria-labelledby="landing-title">
          <h1 id="landing-title">One project. Every decision, in context.</h1>
          <p>
            Move from the first client brief to the approved final cut without
            losing the feedback, version, or person behind it.
          </p>
        </section>

        <section
          className={styles.workflow}
          id="workflow"
          aria-labelledby="workflow-title"
        >
          <div className={styles.workflowHeader}>
            <div>
              <h2 id="workflow-title">North Coast launch</h2>
            </div>
            <div className={styles.projectMeta}>
              <span>Sample project · synthetic data</span>
              <span>Social cut · 48 seconds · v03</span>
            </div>
          </div>

          <div className={styles.workflowSteps} role="group" aria-label="Explore the project stages">
            {workflowStages.map((stage, index) => (
              <button
                aria-pressed={activeStage === stage.id}
                className={styles.workflowStep}
                data-active={activeStage === stage.id}
                key={stage.id}
                onClick={() => setActiveStage(stage.id)}
                type="button"
              >
                <span className={styles.stepNumber}>{index + 1}</span>
                <span>{stage.label}</span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className={styles.stepArrow}
                  size={16}
                />
              </button>
            ))}
          </div>

          <div className={styles.workflowGrid}>
            <article
              className={styles.workflowColumn}
              data-active={activeStage === "brief"}
            >
              <h3>Get the work clear.</h3>
              <p className={styles.columnCopy}>
                Brief, deliverables, owners, and dates begin together.
              </p>
              <div className={styles.briefDetail}>
                <strong>North Coast launch</strong>
                <span>Social cut · 48 seconds</span>
                <span>Due Friday · 3 deliverables</span>
              </div>
            </article>

            <article
              className={styles.workflowColumn}
              data-active={activeStage === "edit"}
            >
              <h3>Keep the team moving.</h3>
              <p className={styles.columnCopy}>
                Editors see what is next and who is waiting.
              </p>
              <div className={styles.editLanes} aria-label="Synthetic editing task lanes">
                <span className={styles.laneOne}>Assembly · Editor A</span>
                <span className={styles.laneTwo}>Color pass · Editor B</span>
                <span className={styles.laneThree}>Captions · Editor A</span>
              </div>
            </article>

            <article
              className={styles.workflowColumn}
              data-active={activeStage === "review"}
            >
              <h3>Feedback lands on frame.</h3>
              <p className={styles.columnCopy}>
                Every note belongs to a version and a moment.
              </p>
              <div className={styles.reviewNotes}>
                <strong>Sample review · v03</strong>
                <p><time>00:14</time> Hold this shot before the title.</p>
                <p><time>00:28</time> Keep this grade for the close.</p>
                <p><time>00:41</time> Move the logo one beat earlier.</p>
              </div>
            </article>

            <article
              className={styles.workflowColumn}
              data-active={activeStage === "delivery"}
            >
              <h3>Finish with a clear yes.</h3>
              <p className={styles.columnCopy}>
                The team and client can see what is approved.
              </p>
              <div className={styles.approvalDetail}>
                <span className={styles.approvalIcon}>
                  <CheckIcon aria-hidden="true" size={16} />
                </span>
                <strong>Approved · final cut</strong>
                <span>Version 04 · client-visible</span>
              </div>
            </article>
          </div>

          <div className={styles.stageReadout} aria-live="polite">
            <span className={styles.readoutLabel}>Selected stage</span>
            <p>{stageDescriptions[activeStage]}</p>
          </div>
        </section>

        <section
          className={styles.productSection}
          id="product"
          aria-labelledby="product-title"
        >
          <div className={styles.sectionHeading}>
            <h2 id="product-title">The whole job, not just the task list.</h2>
            <p>
              Project delivery, review, team workflows, and client access work
              from the same agency workspace.
            </p>
          </div>

          <div className={styles.capabilityExplorer}>
            <div
              className={styles.capabilityList}
              role="group"
              aria-label="Codec Studio capabilities"
            >
              {capabilities.map((capability) => (
                <button
                  aria-pressed={activeCapability === capability.id}
                  className={styles.capabilityButton}
                  data-active={activeCapability === capability.id}
                  key={capability.id}
                  onClick={() => setActiveCapability(capability.id)}
                  type="button"
                >
                  <span>{capability.label}</span>
                  <ChevronRightIcon aria-hidden="true" size={16} />
                </button>
              ))}
            </div>
            <div className={styles.capabilityDetail} aria-live="polite">
              <h3>{selectedCapability.title}</h3>
              <p>{selectedCapability.description}</p>
              <ul>
                {selectedCapability.details.map((detail) => (
                  <li key={detail}>
                    <CheckIcon aria-hidden="true" size={16} />
                    <span>{detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className={styles.rolesSection} id="teams" aria-labelledby="roles-title">
          <div className={styles.sectionHeading}>
            <h2 id="roles-title">A clearer view for every person in the workflow.</h2>
            <p>
              People see the work they need, while client access stays separate
              from internal studio operations.
            </p>
          </div>
          <div className={styles.roleExplorer}>
            <div className={styles.roleOptions} role="group" aria-label="Choose a team role">
              {audienceRoles.map((role) => (
                <button
                  aria-pressed={activeRole === role.id}
                  className={styles.roleButton}
                  data-active={activeRole === role.id}
                  key={role.id}
                  onClick={() => setActiveRole(role.id)}
                  type="button"
                >
                  {role.label}
                </button>
              ))}
            </div>
            <div className={styles.roleDetail} aria-live="polite">
              <h3>{selectedRole.title}</h3>
              <p>{selectedRole.description}</p>
              <Link href="#demo" className={styles.textLink}>
                See it in a demo <ArrowRightIcon aria-hidden="true" size={16} />
              </Link>
            </div>
          </div>
        </section>

        <section className={styles.clientSection} aria-labelledby="client-title">
          <div className={styles.clientCopy}>
            <h2 id="client-title">Give clients a place to review, not another inbox.</h2>
            <p>
              Invite reviewers to see their project progress and client-visible
              video versions. Their portal stays separate from team workload,
              internal notes, and payouts.
            </p>
            <a className={styles.secondaryButton} href="#demo">
              Explore client access
              <ArrowRightIcon aria-hidden="true" size={16} />
            </a>
          </div>
          <div className={styles.portalPreview} aria-label="Synthetic client portal preview">
            <div className={styles.portalHeader}>
              <span>North Coast · Client portal</span>
              <span>2 videos to review</span>
            </div>
            <div className={styles.portalVideo}>
              <span className={styles.portalFrame}>NORTH COAST</span>
              <div>
                <strong>Launch cut · v03</strong>
                <span>Feedback requested · 3 notes</span>
              </div>
            </div>
            <div className={styles.portalFooter}>
              <span>Client-visible versions only</span>
              <span>Project progress · In review</span>
            </div>
          </div>
        </section>

        <section className={styles.plansSection} id="plans" aria-labelledby="plans-title">
          <div className={styles.sectionHeading}>
            <h2 id="plans-title">Choose the right way to start.</h2>
            <p>
              Pricing and checkout are not published yet. Talk with us about a
              pilot, an agency workspace, or an enterprise rollout.
            </p>
          </div>
          <div className={styles.buyingExplorer}>
            <div className={styles.buyingOptions} role="group" aria-label="Choose a buying route">
              {buyingRoutes.map((route) => (
                <button
                  aria-pressed={buyingRoute === route.id}
                  className={styles.buyingButton}
                  data-active={buyingRoute === route.id}
                  key={route.id}
                  onClick={() => setBuyingRoute(route.id)}
                  type="button"
                >
                  <span>{route.label}</span>
                  <ChevronRightIcon aria-hidden="true" size={16} />
                </button>
              ))}
            </div>
            <div className={styles.buyingDetail} aria-live="polite">
              <h3>{selectedBuyingRoute.title}</h3>
              <p>{selectedBuyingRoute.description}</p>
              <a className={styles.secondaryButton} href="#demo">
                {selectedBuyingRoute.action}
                <ArrowRightIcon aria-hidden="true" size={16} />
              </a>
            </div>
          </div>
          <p className={styles.pricingNote}>
            No public plan prices or online checkout are available in this
            version. We will not ask you to pay before scope and terms are agreed.
          </p>
        </section>

        <section className={styles.faqSection} aria-labelledby="faq-title">
          <div className={styles.sectionHeading}>
            <h2 id="faq-title">Before you bring a project over.</h2>
          </div>
          <div className={styles.faqList}>
            <details>
              <summary>Is Codec Studio only for video review?</summary>
              <p>
                No. Video review is central, and the workspace also covers
                projects, team workflows, scripts, client access, and agency
                billing and payouts.
              </p>
            </details>
            <details>
              <summary>Do clients need an internal studio account?</summary>
              <p>
                Agencies can invite a client reviewer into a separate portal or
                share a scoped review link. Client-visible versions and notes
                remain separate from internal studio information.
              </p>
            </details>
            <details>
              <summary>Can I see published pricing or start checkout online?</summary>
              <p>
                Published prices and online checkout are not configured yet.
                Choose a pilot, agency, or enterprise conversation to discuss
                scope and billing.
              </p>
            </details>
          </div>
        </section>

        <section className={styles.demoSection} id="demo" aria-labelledby="demo-title">
          <div className={styles.demoCopy}>
            <h2 id="demo-title">Bring one real workflow to the conversation.</h2>
            <p>
              Tell us what your agency delivers and where client review slows
              things down. We will shape the walkthrough around that.
            </p>
            <p className={styles.noSendNote}>
              This preview has no sales inbox or lead API configured. Preparing
              a request below does not send or store your details.
            </p>
          </div>
          <div className={styles.demoFormWrap}>
            <form className={styles.demoForm} onSubmit={prepareRequest}>
              <label>
                Name
                <input autoComplete="name" name="name" required />
              </label>
              <label>
                Work email
                <input autoComplete="email" name="email" required type="email" />
              </label>
              <label>
                Agency
                <input autoComplete="organization" name="agency" required />
              </label>
              <div className={styles.formRow}>
                <label>
                  Team size
                  <select defaultValue="2-10" name="teamSize">
                    <option value="1">Just me</option>
                    <option value="2-10">2-10</option>
                    <option value="11-50">11-50</option>
                    <option value="51+">51+</option>
                  </select>
                </label>
                <label>
                  Buying route
                  <select
                    name="buyingRoute"
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      if (isBuyingRoute(value)) setBuyingRoute(value);
                    }}
                    value={buyingRoute}
                  >
                    {buyingRoutes.map((route) => (
                      <option key={route.id} value={route.id}>
                        {route.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button className={styles.primaryButton} type="submit">
                Prepare demo request
                <ArrowRightIcon aria-hidden="true" size={16} />
              </button>
            </form>
            {requestDraft ? (
              <div className={styles.requestPreview}>
                <p className={styles.columnLabel}>Request draft</p>
                <pre>{requestDraft}</pre>
                <button
                  className={styles.copyButton}
                  onClick={() => void copyRequestDraft()}
                  type="button"
                >
                  Copy request draft
                </button>
                <p aria-live="polite" className={styles.copyStatus}>
                  {copyStatus ||
                    "Draft created in this browser only. No email has been sent."}
                </p>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <footer className={styles.footer}>
        <Link className={styles.brand} href="/" aria-label="Codec Studio home">
          <span className={styles.brandIcon}>
            <BrandMark className={styles.brandMark} />
          </span>
          <span>Codec Studio</span>
        </Link>
        <span>From client brief to final video delivery.</span>
        <div>
          <Link href="/sign-in">Sign in</Link>
          <a href="#plans">Plans</a>
          <a href="#demo">Request a demo</a>
        </div>
      </footer>
    </main>
  );
}
