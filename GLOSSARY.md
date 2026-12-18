# True Autonomy

An isolated escalation, login-brokering, and human-handoff system that stands between autonomous worker agents and real-world authority, credentials, and human specialists.

## External Owner Facade

Terms that cross the external interface to calling agents. Calling agents see only this vocabulary and never learn about internal tiers, policies, or specialists.

**Owner Request**:
An inquiry, blocker report, login request, or refusal submitted by a **Worker Agent** addressed directly to the **Owner Display Name**.
_Avoid_: Ticket, escalation, job, task

**Owner Display Name**:
The human name or title configured by a **Tenant** (such as "Owner" or a personal first name) that represents authority on every **Owner Request** and **Owner Directive**.
_Avoid_: Alias, persona, bot name

**Owner Directive**:
The authoritative reply returned to a waiting **Worker Agent** instructing it to proceed, resume after external handling, stop cleanly, or honor a refusal, without disclosing which internal **Resolution Tier** produced it.
_Avoid_: Verdict, triage output, callback payload

**Worker Agent**:
Any external autonomous agent or system that submits an **Owner Request** and pauses or polls until it receives an **Owner Directive**.
_Avoid_: Caller, client, bot, subagent

## Internal Trust Boundary

Terms used exclusively inside the isolated control plane, operator cockpit, audit log, and **Specialist** portal.

**Tenant**:
An isolated organization or individual operator owning its own policies, **Standing SOPs**, **Specialists**, **Vault Policy**, channels, and **Kill Switch**.
_Avoid_: Account, customer, workspace, org

**Escalation**:
The internal durable record created for an **Owner Request**, tracking its full lifecycle from deterministic evaluation through resolution, handback, or expiry.
_Avoid_: Ticket, case, incident, issue

**Agent Refusal**:
An **Escalation** opened because a **Worker Agent** declined to perform an action for safety, policy, or confidence reasons, recorded explicitly so a human can handle it externally, clarify scope, or terminate the work cleanly.
_Avoid_: Safety error, rejection, block

**Policy Gate**:
The deterministic rule evaluator that inspects every **Escalation** and every handback before any AI model acts, capping spend, blocking prohibited actions, and constraining which **Resolution Tiers** and credentials are allowed.
_Avoid_: Guardrail, filter, middleware

**Policy Envelope**:
The strict subset of permitted outcomes, spend limits, and **Vault Policy** scopes emitted by the **Policy Gate** that no downstream model or human below **Owner** may widen.
_Avoid_: Permissions object, context, rule result

**Resolution Tier**:
One of three escalating authority levels inside a **Tenant**: **HQ Supervisor**, **Specialist**, or **Owner**.
_Avoid_: Escalation level, lane, queue

**HQ Supervisor**:
The pluggable AI agent configured inside the **Tenant** trust boundary that resolves routine **Escalations** using **Standing SOPs** and, when permitted by the **Policy Envelope**, acts directly on a **Remote Handoff Session** or executes scoped **Blind-Fill** logins.
_Avoid_: Triage bot, meta-agent, auto-approver

**Standing SOP**:
A versioned operational rule or preference authored by the **Owner** that guides the **HQ Supervisor** when answering routine **Escalations**.
_Avoid_: Prompt, memory, playbook, doc

**Specialist**:
A human member of a **Tenant** roster who handles **Escalations** delegated below the **Owner**, classified into one of three **Trust Tiers**: **External Pro**, **Vetted Contractor**, or **Core Ops**.
_Avoid_: VA, contractor, operator, helper

**Trust Tier**:
The authority class assigned to a **Specialist**: **External Pro** (zero-account single-task link, redacted brief), **Vetted Contractor** (named roster identity, capped budget, proxied browser takeover with **Blind-Fill**), or **Core Ops** (trusted internal operations, unmanaged remote links, session revocation).
_Avoid_: Role, permission level, group

**Owner**:
The ultimate human decision-maker for a **Tenant**, reached only when lower **Resolution Tiers** cannot or may not resolve an **Escalation**, and sole holder of **Kill Switch** authority.
_Avoid_: Admin, user, boss, operator

**Kill Switch**:
A **Tenant**-wide emergency stop triggered by the **Owner** that immediately revokes every active **Remote Handoff Session**, halts **HQ Supervisor** actions, zeros spend authority, and returns a halt **Owner Directive** to every waiting **Worker Agent**.
_Avoid_: Pause button, emergency mode, lock

## Login Broker & Remote Handoff

**Remote Handoff Session**:
A time-boxed interactive screen session attached to an **Escalation**, delivered either as a **Managed Session** (proxied, single-use, cryptographically revocable, with a **Handback** bar) or an **External Session** (operator-supplied connection link restricted by **Trust Tier**).
_Avoid_: Screen share, VNC link, browser tab

**Handback**:
The explicit action taken by a **Specialist**, **Owner**, or **HQ Supervisor** to relinquish control of a **Remote Handoff Session**, revoke the viewer link, trigger **Policy Gate** re-validation, and release an **Owner Directive** to the waiting **Worker Agent**.
_Avoid_: Submit, finish, close session

**Vault Policy**:
The rules governing which stored credentials and live one-time codes a **Tenant** permits the **HQ Supervisor** or a **Specialist** to inject, always hard-blocking payment cards from automated access.
_Avoid_: Secret config, password rules

**Blind-Fill**:
Server-side injection of a username, password, live TOTP code, or **Verification Code** directly into a **Managed Session** so the target site is authenticated without exposing the raw secret to the **Worker Agent** or to a **Specialist**.
_Avoid_: Autofill, credential sharing, paste

**Verification Code**:
A short-lived one-time passcode or sign-in link extracted on demand from a **Tenant**-configured verification inbox strictly for an active login **Escalation**.
_Avoid_: Email secret, 2FA text, inbox message

**Off-Hours Window**:
A **Tenant**-configured schedule during which the **Owner** is unavailable for non-critical interrupts, queuing or expiring routine **Escalations** fail-closed while optionally permitting critical emergency alerts to break through.
_Avoid_: Quiet mode, DND, sleep timer
