# issues.meta.md

Specification for creating and editing the [current-issue API contract](../issues.md). Defines purpose, usage patterns, and constraints.

## issues.md goals and principles

- Enables server and client builders to implement current-issue inspection, directory selection, ChunkPlan listing and issue document reads without recovering wire semantics from configuration or filesystem internals.
- Owns the detailed `/issues/*` wire contract that the main API overview summarizes, preserving shared HTTP rules in the overview and comparison acquisition rules in the changes contract.
- Keeps issue selection tracker-neutral and independent of comparison authority: directory metadata, catalog entries and document reads neither parse plans nor replace comparison access checks.
- Describes observable behavior independently of runtime support, release planning and internal component delegation.

## AiDocFormat

[BaseDoc format](AI_DOC_PLUGIN/Formats/BaseDoc/BaseDoc.format.md)

## MUST read before editing issues.md

- [Workspace server API](../overview.md) - Owns shared HTTP access/failure rules, configuration reload and the issue operation summaries that route readers here; edits keep both documents aligned without duplicating overview rules.
- [Workspace changes and file diffs](../changes.md) - Owns comparison path grammar and comparison access rules that issue directory eligibility and ChunkPlan listing reference rather than redefine.
- [Application architecture](../../../../docs/architecture.md) - Owns configuration publication, developer-scope chooser boundaries and repository participation constraints that these endpoints expose.
- [StartSimple methodology](AI_DOC_PLUGIN/Theory/StartSimple.md) - Keeps endpoint rules tied to demonstrated server and client interactions rather than speculative issue-management features.

## MAY read for additional context before editing issues.md

- [Current-issue context and choices](../../../src/components/current-issue/docs/UnitGuide.md) - Relevant when issue interpretation or directory chooser boundaries change.
- [ChunkPlan catalog](../../../src/components/chunk-plans/docs/UnitGuide.md) - Relevant when ChunkPlan enumeration bounds or sorting boundaries change.
- [Current issue documents](../../../src/components/issue-documents/docs/UnitGuide.md) - Relevant when live roadmap/spec read safety or refusal semantics change.

## issues.md typical use context

### 💡 Distinct usage patterns for issues.md

#### Usage inherited from the API overview

`issues.md` is a satellite of the [workspace server API](../overview.md). Usage initially follows the overview's current-issue references and component guides; direct usage has not yet been observed.

### Role issues.md serves during use

- Normative reference for `/issues/*` inspection, selection, ChunkPlan listing and document reads.
- Detailed companion to the main API overview for server, UI and CLI builders.
