"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  MenuIcon,
  XIcon,
} from "lucide-react";
import {
  BrandMark,
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@repo/ui";
import { MAIN_ID, SkipLink } from "@/components/shell/skip-link";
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
}> = [
  {
    id: "pilot",
    label: "Pilot",
    title: "Start with a focused pilot.",
    description:
      "For an agency validating its workflow with a small set of active projects. Setup and invoicing are coordinated directly.",
  },
  {
    id: "agency",
    label: "Agency",
    title: "Fit the workspace to your team.",
    description:
      "Talk through your editors, client review process, storage needs, and how the team hands work off.",
  },
  {
    id: "enterprise",
    label: "Enterprise",
    title: "Plan a broader rollout.",
    description:
      "Review team structure, client access, workspace needs, and billing with a Codec Studio representative.",
  },
];

const NAV_LINKS: Array<{ label: string; href: string }> = [
  { label: "Product", href: "#product" },
  { label: "Features", href: "#product" },
  { label: "Workflow", href: "#workflow" },
  { label: "For Agencies", href: "#access" },
  { label: "Pricing", href: "#plans" },
];

export function MarketingLanding() {
  const [activeStage, setActiveStage] = useState<WorkflowStage>("review");
  const [activeCapability, setActiveCapability] =
    useState<Capability>("review");
  const [activeRole, setActiveRole] = useState<AudienceRole>("owner");
  const [buyingRoute, setBuyingRoute] = useState<BuyingRoute>("agency");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  return (
    <div className={styles.page}>
      <SkipLink />
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <header className={styles.header}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/" aria-label="Codec Studio home">
              <span className={styles.brandIcon}>
                <BrandMark className={styles.brandMark} />
              </span>
              <span>Codec Studio</span>
            </Link>
            <nav className={styles.navigation} aria-label="Main navigation">
              {NAV_LINKS.map((link) => (
                <Link
                  key={link.label}
                  href={link.href}
                  className={styles.navLink}
                >
                  {link.label}
                </Link>
              ))}
            </nav>
            <div className={styles.headerActions}>
              <Link className={styles.signIn} href="/sign-in">
                Sign in
              </Link>
              <Link className={styles.primaryButton} href="/request-access">
                Get Started
                <ArrowRightIcon aria-hidden="true" size={16} />
              </Link>
              {/* The trigger itself, so that the focus comes back to it when the menu closes. */}
              <SheetTrigger className={styles.mobileMenuButton} aria-label="Open navigation">
                <MenuIcon aria-hidden="true" size={20} />
              </SheetTrigger>
            </div>
          </div>
        </header>

        <SheetContent
          side="right"
          className={styles.mobileSheet}
        >
          <SheetHeader>
            <SheetTitle>Navigation</SheetTitle>
            <SheetDescription>Explore Codec Studio</SheetDescription>
          </SheetHeader>
          <div className={styles.mobileMenuList}>
            {NAV_LINKS.map((link) => (
              <Link
                key={link.label}
                href={link.href}
                onClick={() => setMobileMenuOpen(false)}
                className={styles.mobileNavLink}
              >
                {link.label}
              </Link>
            ))}
            <div className={styles.mobileMenuActions}>
              <Link
                href="/sign-in"
                className={styles.mobileNavLink}
                onClick={() => setMobileMenuOpen(false)}
              >
                Sign in
              </Link>
              <Link
                href="/request-access"
                className={styles.mobilePrimaryButton}
                onClick={() => setMobileMenuOpen(false)}
              >
                Get Started
              </Link>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <main id={MAIN_ID} tabIndex={-1} className={styles.content}>
        <section className={styles.hero} aria-labelledby="landing-title">
          <h1 id="landing-title">Run your video-editing agency from brief to final delivery.</h1>
          <p>
            Manage client projects, assign production work, review videos frame by
            frame, collect approvals and coordinate your entire agency from one
            connected workspace.
          </p>
          <div className={styles.heroActions}>
            <Link className={styles.primaryButton} href="/request-access">
              Request access
              <ArrowRightIcon aria-hidden="true" size={16} />
            </Link>
            <a className={styles.secondaryButton} href="#workflow">
              Explore the Workflow
            </a>
          </div>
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
              <div className={styles.editLanes}>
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
              <Link href="/request-access" className={styles.textLink}>
                Request access <ArrowRightIcon aria-hidden="true" size={16} />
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
            <Link className={styles.secondaryButton} href="/request-access">
              Request studio access
              <ArrowRightIcon aria-hidden="true" size={16} />
            </Link>
            <Link className={styles.textLink} href="/request-access">
              Request access
              <ArrowRightIcon aria-hidden="true" size={16} />
            </Link>
          </div>
          <div className={styles.portalPreview}>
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
              <Link className={styles.secondaryButton} href="/request-access">
                Request access
                <ArrowRightIcon aria-hidden="true" size={16} />
              </Link>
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

        <section className={styles.demoSection} id="access" aria-labelledby="access-title">
          <div className={styles.demoCopy}>
            <h2 id="access-title">Bring your workflow to Codec Studio.</h2>
            <p>
              Tell us about your agency, team, and client review process in the
              access request. The team reviews requests before creating a
              workspace.
            </p>
            <p className={styles.noSendNote}>
              No public pricing or checkout is available. Nothing is charged
              and no workspace is created before approval.
            </p>
          </div>
          <div className={styles.demoFormWrap}>
            <div className={styles.accessCtas}>
              <Link className={styles.primaryButton} href="/request-access">
                Request studio access
                <ArrowRightIcon aria-hidden="true" size={16} />
              </Link>
              <Link className={styles.secondaryButton} href="/accept-invite">
                Accept an invitation
              </Link>
              <Link className={styles.secondaryButton} href="/sign-in">
                Sign in
              </Link>
            </div>
            <p className={styles.copyStatus}>
              Already invited by an agency? Open the workspace using the link in
              your invitation email.
            </p>
          </div>
        </section>

        <section className={styles.ctaSection} id="cta" aria-labelledby="cta-title">
          <div className={styles.ctaCopy}>
            <h2 id="cta-title">
              Everything your video agency needs to deliver better work,
              together.
            </h2>
            <Link className={styles.primaryButton} href="/request-access">
              Create Your Agency Workspace
              <ArrowRightIcon aria-hidden="true" size={16} />
            </Link>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <Link className={styles.brand} href="/" aria-label="Codec Studio home">
          <span className={styles.brandIcon}>
            <BrandMark className={styles.brandMark} />
          </span>
          <span>Codec Studio</span>
        </Link>
        <div className={styles.footerLinks}>
          <div className={styles.footerColumn}>
            <Link href="#product">Product</Link>
            <Link href="#product">Features</Link>
            <Link href="#plans">Pricing</Link>
          </div>
          <div className={styles.footerColumn}>
            <Link href="/contact">Contact</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
          </div>
          <div className={styles.footerColumn}>
            <Link href="/sign-in">Sign in</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
