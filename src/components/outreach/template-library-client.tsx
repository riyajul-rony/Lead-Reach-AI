"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  FileText,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { renderEmailTemplate } from "@/server/email/template-renderer";
import type { OutreachTemplateDTO, TemplateVariant } from "@/server/email/template-library-service";

interface TemplateLibraryClientProps {
  initialTemplates: OutreachTemplateDTO[];
  initialTotal: number;
  initialPage: number;
  pageSize: number;
  workspaceId: string;
  initialLoadError?: string | null;
}

const SAMPLE_PREVIEW_VARS = {
  first_name: "Suzanne",
  company_name: "Bechtel Group",
  website: "bechtel.com",
  city: "Reston",
  sender_first_name: "Alex",
  business_address: "100 Main St, Suite 400",
};

function makeSeededRng(seedOffset: number) {
  let state = (seedOffset * 1664525 + 1013904223) >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

export function TemplateLibraryClient({
  initialTemplates,
  initialTotal,
  initialPage,
  pageSize,
  workspaceId,
  initialLoadError = null,
}: TemplateLibraryClientProps) {
  const [templates, setTemplates] = useState<OutreachTemplateDTO[]>(initialTemplates);
  const [total, setTotal] = useState<number>(initialTotal);
  const [page, setPage] = useState<number>(initialPage);
  const [search, setSearch] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialLoadError);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit modal state
  const [editorOpen, setEditorOpen] = useState<boolean>(false);
  const [editingTemplate, setEditingTemplate] = useState<OutreachTemplateDTO | null>(null);
  const [formName, setFormName] = useState<string>("");
  const [formCategory, setFormCategory] = useState<string>("");
  const [formSubject, setFormSubject] = useState<string>("");
  const [formBody, setFormBody] = useState<string>("");
  const [enableVariantB, setEnableVariantB] = useState<boolean>(false);
  const [variantBSubject, setVariantBSubject] = useState<string>("");
  const [variantBBody, setVariantBBody] = useState<string>("");
  const [saving, setSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [spinSeed, setSpinSeed] = useState<number>(1);

  // Preview drawer state
  const [previewTarget, setPreviewTarget] = useState<OutreachTemplateDTO | null>(null);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const fetchTemplatesPage = async (nextPage: number, nextSearch: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams({
        workspaceId,
        page: String(nextPage),
        pageSize: String(pageSize),
      });
      if (nextSearch.trim()) qs.set("q", nextSearch.trim());
      const res = await fetch(`/api/v1/outreach/templates?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to load templates.");
      }
      setTemplates(json.data.templates || []);
      setTotal(json.data.total ?? 0);
      setPage(json.data.page ?? nextPage);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to load templates.");
    } finally {
      setLoading(false);
    }
  };

  const openCreateModal = () => {
    setEditingTemplate(null);
    setFormName("");
    setFormCategory("Cold Intro");
    setFormSubject("{Quick question|Thought on} {{company_name|your team}}");
    setFormBody(
      "{Hi|Hello} {{first_name|there}},\n\nI was looking at {{website|your company}} and wanted to share an idea for {{company_name|your team}}.\n\nOpen to a quick 5-minute chat this week?\n\nBest,\n{{sender_first_name|Alex}}"
    );
    setEnableVariantB(false);
    setVariantBSubject("");
    setVariantBBody("");
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditModal = (tpl: OutreachTemplateDTO) => {
    setEditingTemplate(tpl);
    setFormName(tpl.name);
    setFormCategory(tpl.category || "");
    setFormSubject(tpl.subject_template);
    setFormBody(tpl.body_template);
    const varB = tpl.variants?.[0];
    if (varB) {
      setEnableVariantB(true);
      setVariantBSubject(varB.subject_template);
      setVariantBBody(varB.body_template);
    } else {
      setEnableVariantB(false);
      setVariantBSubject("");
      setVariantBBody("");
    }
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!formName.trim() || !formSubject.trim() || !formBody.trim()) {
      setFormError("Template name, subject, and body are required.");
      return;
    }
    if (enableVariantB && (!variantBSubject.trim() || !variantBBody.trim())) {
      setFormError("Please complete both Variant B subject and body or disable Variant B.");
      return;
    }

    const variants: TemplateVariant[] =
      enableVariantB && variantBSubject.trim() && variantBBody.trim()
        ? [
            {
              label: "B",
              subject_template: variantBSubject.trim(),
              body_template: variantBBody,
              weight: 50,
            },
          ]
        : [];

    setSaving(true);
    try {
      const endpoint = editingTemplate
        ? `/api/v1/outreach/templates/${editingTemplate.id}`
        : "/api/v1/outreach/templates";
      const method = editingTemplate ? "PATCH" : "POST";

      const res = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          name: formName.trim(),
          category: formCategory.trim() || null,
          subject_template: formSubject.trim(),
          body_template: formBody,
          variants,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to save template.");
      }

      setEditorOpen(false);
      setStatusMessage(editingTemplate ? "Template updated." : "Template saved to workspace library.");
      await fetchTemplatesPage(editingTemplate ? page : 1, search);
    } catch (err: any) {
      setFormError(err?.message || "Failed to save template.");
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (tpl: OutreachTemplateDTO) => {
    setBusyId(tpl.id);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/v1/outreach/templates/${tpl.id}/duplicate?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to duplicate template.");
      }
      setStatusMessage(`Duplicated "${tpl.name}".`);
      await fetchTemplatesPage(1, search);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to duplicate template.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (tpl: OutreachTemplateDTO) => {
    setBusyId(tpl.id);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/v1/outreach/templates/${tpl.id}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to delete template.");
      }
      setStatusMessage(`Deleted "${tpl.name}".`);
      const nextPage = templates.length === 1 && page > 1 ? page - 1 : page;
      await fetchTemplatesPage(nextPage, search);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to delete template.");
    } finally {
      setBusyId(null);
    }
  };

  const editorRenderedSubject = useMemo(
    () =>
      renderEmailTemplate(
        formSubject || "",
        SAMPLE_PREVIEW_VARS,
        "https://app.leadreach.ai/u/preview",
        makeSeededRng(spinSeed + 11)
      ),
    [formSubject, spinSeed]
  );

  const editorRenderedBody = useMemo(
    () =>
      renderEmailTemplate(
        formBody || "",
        SAMPLE_PREVIEW_VARS,
        "https://app.leadreach.ai/u/preview",
        makeSeededRng(spinSeed + 37)
      ),
    [formBody, spinSeed]
  );

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            fetchTemplatesPage(1, search);
          }}
          className="flex items-center gap-2 flex-1 max-w-md"
        >
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search templates by name, subject, or category..."
              className="input pl-8 h-9 text-xs w-full"
            />
          </div>
          <Button type="submit" variant="secondary" size="sm" disabled={loading}>
            Search
          </Button>
        </form>

        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={openCreateModal}
          icon={<Plus size={14} />}
        >
          New Template
        </Button>
      </div>

      {statusMessage && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Check size={14} /> {statusMessage}
          </span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-muted hover:text-fg cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-700 dark:text-rose-300"
        >
          {errorMsg}
        </div>
      )}

      {/* Loading State */}
      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-44 rounded-xl border border-border bg-surface animate-pulse" />
          ))}
        </div>
      ) : templates.length === 0 ? (
        <EmptyState
          icon={<FileText size={20} />}
          title="No outreach templates saved yet"
          description="Create reusable cold email templates with spintax, merge tags, and A/B variants for your workspace."
          actionLabel="Create First Template"
          onAction={openCreateModal}
          actionIcon={<Plus size={14} />}
        />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-xl border border-border bg-surface p-5 flex flex-col justify-between gap-4 hover:border-borderStrong transition-colors"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-fg truncate">{tpl.name}</h3>
                      <div className="flex items-center gap-1.5 flex-wrap mt-1">
                        {tpl.category && (
                          <Badge variant="neutral" size="sm">
                            {tpl.category}
                          </Badge>
                        )}
                        {tpl.variants.length > 0 && (
                          <Badge variant="accent" size="sm">
                            A/B Variant ({tpl.variants.length + 1})
                          </Badge>
                        )}
                        {(tpl.subject_template.includes("{") || tpl.body_template.includes("{")) && (
                          <Badge variant="neutral" size="sm">
                            Spintax / Merge Tags
                          </Badge>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-fg font-medium truncate">
                    Subject: <span className="text-muted font-normal">{tpl.subject_template}</span>
                  </div>
                  <p className="text-xs text-muted line-clamp-3 whitespace-pre-line">
                    {tpl.body_template}
                  </p>
                </div>

                <div className="pt-3 border-t border-border flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPreviewTarget(tpl)}
                      icon={<Eye size={13} />}
                    >
                      Preview
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => openEditModal(tpl)}
                      icon={<Edit3 size={13} />}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busyId === tpl.id}
                      onClick={() => handleDuplicate(tpl)}
                      icon={busyId === tpl.id ? <Loader2 size={13} className="animate-spin" /> : <Copy size={13} />}
                    >
                      Duplicate
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busyId === tpl.id}
                      onClick={() => handleDelete(tpl)}
                      icon={<Trash2 size={13} className="text-rose-500" />}
                    >
                      Delete
                    </Button>
                  </div>

                  <Link href={`/app/outreach/new?mode=custom&template_id=${tpl.id}`}>
                    <Button variant="primary" size="sm" icon={<Send size={12} />}>
                      Use in Campaign
                    </Button>
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-muted pt-2">
              <span>
                Page {page} of {totalPages} ({total} templates)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={page <= 1 || loading}
                  onClick={() => fetchTemplatesPage(page - 1, search)}
                  icon={<ChevronLeft size={13} />}
                >
                  Previous
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={page >= totalPages || loading}
                  onClick={() => fetchTemplatesPage(page + 1, search)}
                  rightIcon={<ChevronRight size={13} />}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Create / Edit Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
          <div className="bg-surface border border-border rounded-2xl max-w-4xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-fg">
                  {editingTemplate ? "Edit Outreach Template" : "Create Outreach Template"}
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  Supports merge tags (e.g. {"{{first_name|there}}"}), spintax (e.g. {"{Hi|Hello}"}), and A/B testing variants.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded-lg border border-border text-muted hover:text-fg cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
              >
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveTemplate} className="grid gap-5 lg:grid-cols-2">
              <div className="space-y-3.5">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold text-fg block mb-1">Template Name *</label>
                    <input
                      type="text"
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      className="input h-9 text-xs w-full"
                      placeholder="e.g. SaaS Founder Intro"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-fg block mb-1">Category</label>
                    <input
                      type="text"
                      value={formCategory}
                      onChange={(e) => setFormCategory(e.target.value)}
                      className="input h-9 text-xs w-full"
                      placeholder="e.g. Cold Intro, Follow-Up"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-semibold text-fg block mb-1">Subject Template *</label>
                  <input
                    type="text"
                    value={formSubject}
                    onChange={(e) => setFormSubject(e.target.value)}
                    className="input h-9 text-xs w-full"
                    placeholder="{Quick question|Idea} for {{company_name}}"
                    required
                  />
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {["first_name|there", "company_name|your company", "website", "sender_first_name"].map(
                    (tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setFormBody((prev) => `${prev}{{${tag}}}`)}
                        className="px-2 py-0.5 rounded bg-bgSubtle border border-border text-[10px] font-mono text-fg hover:border-primary/50 cursor-pointer"
                      >
                        + {`{{${tag}}}`}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    onClick={() => setFormBody((prev) => `{Hi|Hello|Hey} ${prev}`)}
                    className="px-2 py-0.5 rounded bg-bgSubtle border border-border text-[10px] text-fg hover:border-primary/50 cursor-pointer"
                  >
                    + Spintax
                  </button>
                </div>

                <div>
                  <label className="text-xs font-semibold text-fg block mb-1">Body Template *</label>
                  <textarea
                    rows={8}
                    value={formBody}
                    onChange={(e) => setFormBody(e.target.value)}
                    className="input w-full text-xs leading-relaxed py-2"
                    required
                  />
                </div>

                {/* Optional Variant B */}
                <div className="rounded-xl border border-border bg-bgSubtle p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg flex items-center gap-1.5">
                      <Sparkles size={13} className="text-primary" /> A/B Variant B (Optional)
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (!enableVariantB) {
                          if (!variantBSubject) setVariantBSubject(formSubject);
                          if (!variantBBody) setVariantBBody(formBody);
                        }
                        setEnableVariantB(!enableVariantB);
                      }}
                    >
                      {enableVariantB ? "Remove Variant B" : "+ Add Variant B"}
                    </Button>
                  </div>
                  {enableVariantB && (
                    <div className="space-y-2 pt-1">
                      <input
                        type="text"
                        value={variantBSubject}
                        onChange={(e) => setVariantBSubject(e.target.value)}
                        className="input h-8 text-xs w-full"
                        placeholder="Variant B subject..."
                      />
                      <textarea
                        rows={4}
                        value={variantBBody}
                        onChange={(e) => setVariantBBody(e.target.value)}
                        className="input w-full text-xs py-2"
                        placeholder="Variant B email body..."
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Live Preview */}
              <div className="rounded-xl border border-border bg-bgSubtle p-4 space-y-3 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">Live Spintax &amp; Merge Tag Preview</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setSpinSeed((s) => s + 1)}
                      icon={<RotateCcw size={12} />}
                    >
                      Re-spin
                    </Button>
                  </div>

                  <div className="rounded-lg border border-border bg-surface p-3 space-y-2 text-xs">
                    <div className="border-b border-border pb-2">
                      <span className="text-muted">Subject:</span>{" "}
                      <span className="font-semibold text-fg">{editorRenderedSubject}</span>
                    </div>
                    <div className="whitespace-pre-wrap text-fg leading-relaxed">
                      {editorRenderedBody}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setEditorOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={saving}>
                    {saving ? "Saving..." : editingTemplate ? "Save Changes" : "Create Template"}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Modal */}
      {previewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
          <div className="bg-surface border border-border rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-fg">{previewTarget.name}</h3>
                <p className="text-xs text-muted">Rendered preview with sample prospect data</p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setSpinSeed((s) => s + 1)}
                  icon={<RotateCcw size={12} />}
                >
                  Re-spin
                </Button>
                <button
                  type="button"
                  onClick={() => setPreviewTarget(null)}
                  className="p-1.5 rounded-lg border border-border text-muted hover:text-fg cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-bgSubtle p-4 space-y-2 text-xs">
              <div className="font-semibold text-fg border-b border-border pb-2">
                Subject:{" "}
                {renderEmailTemplate(
                  previewTarget.subject_template,
                  SAMPLE_PREVIEW_VARS,
                  "https://app.leadreach.ai/u/preview",
                  makeSeededRng(spinSeed + 5)
                )}
              </div>
              <div className="whitespace-pre-wrap text-fg leading-relaxed">
                {renderEmailTemplate(
                  previewTarget.body_template,
                  SAMPLE_PREVIEW_VARS,
                  "https://app.leadreach.ai/u/preview",
                  makeSeededRng(spinSeed + 19)
                )}
              </div>
            </div>

            {previewTarget.variants.length > 0 && (
              <div className="rounded-xl border border-border bg-bgSubtle p-4 space-y-2 text-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-primary">
                  Variant {previewTarget.variants[0].label}
                </div>
                <div className="font-semibold text-fg">
                  Subject:{" "}
                  {renderEmailTemplate(
                    previewTarget.variants[0].subject_template,
                    SAMPLE_PREVIEW_VARS,
                    "https://app.leadreach.ai/u/preview",
                    makeSeededRng(spinSeed + 29)
                  )}
                </div>
                <div className="whitespace-pre-wrap text-fg leading-relaxed">
                  {renderEmailTemplate(
                    previewTarget.variants[0].body_template,
                    SAMPLE_PREVIEW_VARS,
                    "https://app.leadreach.ai/u/preview",
                    makeSeededRng(spinSeed + 41)
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setPreviewTarget(null)}>
                Close
              </Button>
              <Link href={`/app/outreach/new?mode=custom&template_id=${previewTarget.id}`}>
                <Button variant="primary" size="sm" icon={<Send size={13} />}>
                  Use in Campaign
                </Button>
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
