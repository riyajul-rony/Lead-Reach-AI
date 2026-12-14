"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import {
  Search,
  Send,
  Globe,
  Star,
  Trash2,
  Building2,
  Plus,
  X,
  AlertTriangle,
  Pencil,
  ChevronLeft,
  ChevronRight,
  Loader2,
  ExternalLink,
  FolderKanban,
  FolderPlus,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { PastSearchExportButton } from "@/components/leads/past-search-export-button";
import { ManageListsDialog } from "@/components/leads/manage-lists-dialog";
import { SaveToListDialog, type LeadListItem } from "@/components/leads/save-to-list-dialog";
import { EmailVerificationBadge } from "@/components/leads/email-verification-badge";
import { cleanMetaAdUrl, hasUnresolvedTemplatePlaceholder } from "@/lib/meta-ads-url";

export interface GatheredLeadRow {
  id: string;
  company_name: string;
  email: string | null;
  email_status: string | null;
  email_verification_status?: string | null;
  email_verification_provider?: string | null;
  email_verified_at?: string | null;
  email_source: string | null;
  additional_emails?: string[];
  phone: string | null;
  phone_raw: string | null;
  website: string | null;
  rating: number | null;
  reviews_count: number | null;
  city: string | null;
  state: string | null;
  country: string | null;
  address: string | null;
  notes: string | null;
  tags: string[];
  status: string;
  source: string;
  search_id: string | null;
  facebook_url: string | null;
  instagram_url: string | null;
  linkedin_url: string | null;
  extra?: any;
  collected_at: string | null;
}

interface RunningCampaignConflict {
  affectedLeadIds: string[];
  queuedCount: number;
  campaigns: Array<{ id: string; name: string }>;
}

interface GatheredLeadsTableProps {
  initialLeads: GatheredLeadRow[];
  initialTotal: number;
  initialPage: number;
  initialPageSize: number;
  initialLists?: LeadListItem[];
  initialFilters?: {
    q?: string;
    source?: string;
    emailStatus?: string;
    listId?: string;
  };
}

const LEAD_STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "replied", label: "Replied" },
  { value: "bounced", label: "Bounced" },
  { value: "unsubscribed", label: "Unsubscribed" },
  { value: "do_not_contact", label: "Do Not Contact" },
];

export function GatheredLeadsTable({
  initialLeads,
  initialTotal,
  initialPage,
  initialPageSize,
  initialLists,
  initialFilters,
}: GatheredLeadsTableProps) {
  const [leads, setLeads] = useState<GatheredLeadRow[]>(initialLeads);
  const [total, setTotal] = useState(initialTotal);
  const [page, setPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const [lists, setLists] = useState<LeadListItem[]>(initialLists ?? []);

  const [q, setQ] = useState(initialFilters?.q || "");
  const [debouncedQ, setDebouncedQ] = useState(initialFilters?.q || "");
  const [sourceFilter, setSourceFilter] = useState(initialFilters?.source || "");
  const [emailStatusFilter, setEmailStatusFilter] = useState(initialFilters?.emailStatus || "");
  const [listFilter, setListFilter] = useState(initialFilters?.listId || "");
  const [manageListsOpen, setManageListsOpen] = useState(false);
  const [addToListOpen, setAddToListOpen] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Detail & Edit Drawer
  const [drawerLead, setDrawerLead] = useState<GatheredLeadRow | null>(null);
  const [editForm, setEditForm] = useState({
    company_name: "",
    email: "",
    phone: "",
    website: "",
    city: "",
    address: "",
    status: "new",
    notes: "",
  });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Delete confirmation modal
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
  const [deleteConflicts, setDeleteConflicts] = useState<RunningCampaignConflict | null>(null);
  const [checkingDelete, setCheckingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const isFirstMount = useRef(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(q);
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  const fetchLeadsPage = async (opts?: {
    targetPage?: number;
    targetPageSize?: number;
    targetQ?: string;
    targetSource?: string;
    targetEmailStatus?: string;
    targetListId?: string;
  }) => {
    const nextPage = opts?.targetPage ?? page;
    const nextPageSize = opts?.targetPageSize ?? pageSize;
    const nextQ = opts?.targetQ ?? debouncedQ;
    const nextSource = opts?.targetSource ?? sourceFilter;
    const nextEmailStatus = opts?.targetEmailStatus ?? emailStatusFilter;
    const nextListId = opts?.targetListId ?? listFilter;

    setLoading(true);
    setErrorMsg(null);

    try {
      const qs = new URLSearchParams();
      qs.set("page", String(nextPage));
      qs.set("pageSize", String(nextPageSize));
      if (nextQ.trim()) qs.set("q", nextQ.trim());
      if (nextSource) qs.set("source", nextSource);
      if (nextEmailStatus) qs.set("email_status", nextEmailStatus);
      if (nextListId) qs.set("list_id", nextListId);

      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.set("page", String(nextPage));
        url.searchParams.set("pageSize", String(nextPageSize));
        if (nextQ.trim()) url.searchParams.set("q", nextQ.trim());
        else url.searchParams.delete("q");
        if (nextSource) url.searchParams.set("source", nextSource);
        else url.searchParams.delete("source");
        if (nextEmailStatus) url.searchParams.set("email_status", nextEmailStatus);
        else url.searchParams.delete("email_status");
        if (nextListId) url.searchParams.set("list_id", nextListId);
        else url.searchParams.delete("list_id");
        window.history.replaceState(null, "", url.toString());
      }

      const res = await fetch(`/api/v1/leads?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to load leads");
      }

      const fetchedLeads: GatheredLeadRow[] = (json.data?.leads || []).map((l: any) => ({
        ...l,
        rating: l.rating != null ? Number(l.rating) : null,
      }));

      setLeads(fetchedLeads);
      setTotal(Number(json.data?.total ?? fetchedLeads.length));
      setSelectedIds(new Set());
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to load leads.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }
    fetchLeadsPage({ targetPage: page, targetPageSize: pageSize });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, debouncedQ, sourceFilter, emailStatusFilter, listFilter]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const pageIds = useMemo(() => leads.map((l) => l.id), [leads]);
  const selectedOnPageCount = useMemo(
    () => pageIds.filter((id) => selectedIds.has(id)).length,
    [pageIds, selectedIds]
  );
  const isAllPageSelected = pageIds.length > 0 && selectedOnPageCount === pageIds.length;
  const isPartialSelected = selectedOnPageCount > 0 && selectedOnPageCount < pageIds.length;

  const toggleSelectAll = () => {
    if (isAllPageSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(pageIds));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exportLeads = useMemo(() => {
    if (selectedIds.size > 0) {
      return leads.filter((l) => selectedIds.has(l.id));
    }
    return leads;
  }, [leads, selectedIds]);

  const openDrawer = (lead: GatheredLeadRow) => {
    setDrawerLead(lead);
    setEditError(null);
    setEditForm({
      company_name: lead.company_name || "",
      email: lead.email || "",
      phone: lead.phone || lead.phone_raw || "",
      website: lead.website || "",
      city: lead.city || "",
      address: lead.address || "",
      status: lead.status || "new",
      notes: lead.notes || "",
    });
  };

  const handleSaveDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerLead) return;
    setSavingEdit(true);
    setEditError(null);

    try {
      const res = await fetch(`/api/v1/leads/${encodeURIComponent(drawerLead.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company_name: editForm.company_name.trim(),
          email: editForm.email.trim() ? editForm.email.trim() : null,
          phone: editForm.phone.trim() ? editForm.phone.trim() : null,
          website: editForm.website.trim() ? editForm.website.trim() : null,
          city: editForm.city.trim() ? editForm.city.trim() : null,
          address: editForm.address.trim() ? editForm.address.trim() : null,
          status: editForm.status,
          notes: editForm.notes.trim() ? editForm.notes.trim() : null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to update lead");
      }

      const updated: GatheredLeadRow = {
        ...json.data.lead,
        rating: json.data.lead.rating != null ? Number(json.data.lead.rating) : null,
      };
      setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      setDrawerLead(updated);
      setNoticeMsg(`Saved changes to ${updated.company_name}.`);
    } catch (err: any) {
      setEditError(err?.message || "Failed to update lead");
    } finally {
      setSavingEdit(false);
    }
  };

  const requestDeleteLeads = async (ids: string[]) => {
    if (ids.length === 0) return;
    setPendingDeleteIds(ids);
    setDeleteConflicts(null);
    setDeleteDialogOpen(true);
    setCheckingDelete(true);
    try {
      const res = await fetch("/api/v1/leads/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, checkOnly: true }),
      });
      const json = await res.json();
      if (res.ok && json.data?.conflicts) {
        setDeleteConflicts(json.data.conflicts);
      }
    } catch {
      // Non-fatal preflight check
    } finally {
      setCheckingDelete(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (pendingDeleteIds.length === 0) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/v1/leads/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: pendingDeleteIds }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to delete leads");
      }

      const deletedCount = Number(json.data?.deletedCount ?? pendingDeleteIds.length);
      const removedQueue = Number(json.data?.removedFromQueueCount ?? 0);

      setDeleteDialogOpen(false);
      if (drawerLead && pendingDeleteIds.includes(drawerLead.id)) {
        setDrawerLead(null);
      }
      setPendingDeleteIds([]);
      setSelectedIds(new Set());

      setNoticeMsg(
        `Deleted ${deletedCount} lead${deletedCount === 1 ? "" : "s"}${
          removedQueue > 0 ? ` and removed ${removedQueue} queued campaign entry(s)` : ""
        }.`
      );

      const remainingOnPage = leads.length - deletedCount;
      const nextPage = remainingOnPage <= 0 && page > 1 ? page - 1 : page;
      if (nextPage !== page) {
        setPage(nextPage);
      } else {
        await fetchLeadsPage({ targetPage: nextPage });
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to delete leads.");
    } finally {
      setDeleting(false);
    }
  };

  const hasActiveFilters = Boolean(
    debouncedQ.trim() || sourceFilter || emailStatusFilter || listFilter
  );

  return (
    <div className="rounded-[8px] border border-border bg-surface p-5 space-y-4 transition-colors duration-150 hover:border-borderStrong">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-text">
            Gathered Leads ({total.toLocaleString()})
          </h2>
          <p className="text-xs text-text-muted mt-0.5">
            Enriched with business emails found on websites (unverified), phone numbers, and websites. Click a row to view or edit details.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<FolderKanban size={13} />}
            onClick={() => setManageListsOpen(true)}
          >
            Manage Lists
          </Button>
          {exportLeads.length > 0 && (
            <PastSearchExportButton
              leads={exportLeads}
              searchTitle="gathered-leads"
              source={sourceFilter || "all"}
            />
          )}
          <Link href="/app/outreach/new">
            <Button variant="primary" size="sm" icon={<Send size={13} />}>
              Launch Outreach
            </Button>
          </Link>
        </div>
      </div>

      {/* Search, Filter & Page Size Toolbar */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-text-subtle pointer-events-none"
            />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder="Search company, email, phone, city..."
              className="input h-9 pl-8 pr-7 text-xs w-full"
            />
            {q && (
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setPage(1);
                }}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-subtle hover:text-text cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <select
            aria-label="Filter by source"
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value);
              setPage(1);
            }}
            className="input h-9 text-xs px-2.5"
          >
            <option value="">All Sources</option>
            <option value="google_maps">Google Maps</option>
            <option value="meta_ads">Meta Ads</option>
            <option value="linkedin">LinkedIn</option>
          </select>

          <select
            aria-label="Filter by email status"
            value={emailStatusFilter}
            onChange={(e) => {
              setEmailStatusFilter(e.target.value);
              setPage(1);
            }}
            className="input h-9 text-xs px-2.5"
          >
            <option value="">All Email States</option>
            <option value="has_email">Has Email</option>
            <option value="missing_email">No Email</option>
            <option value="verified">Verified</option>
            <option value="catch_all">Catch-All</option>
            <option value="invalid">Invalid</option>
            <option value="unverified">Unverified</option>
          </select>

          <select
            aria-label="Filter by list"
            value={listFilter}
            onChange={(e) => {
              setListFilter(e.target.value);
              setPage(1);
            }}
            className="input h-9 text-xs px-2.5 max-w-[200px]"
          >
            <option value="">All Lists</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.memberCount})
              </option>
            ))}
          </select>

          {hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setQ("");
                setDebouncedQ("");
                setSourceFilter("");
                setEmailStatusFilter("");
                setListFilter("");
                setPage(1);
              }}
            >
              Reset
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-text-muted shrink-0">
          <span>Rows per page:</span>
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="input h-8 text-xs px-2"
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </div>

      {/* Notices & Errors */}
      {noticeMsg && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span>{noticeMsg}</span>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="font-bold hover:opacity-75 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => fetchLeadsPage()}
            className="underline font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Bulk Selection Bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-bg-subtle px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-text">
              {selectedIds.size} lead{selectedIds.size === 1 ? "" : "s"} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-text-muted hover:text-text underline cursor-pointer"
            >
              Clear selection
            </button>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon={<FolderPlus size={13} />}
              onClick={() => setAddToListOpen(true)}
            >
              Add to list ({selectedIds.size})
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              icon={<Trash2 size={13} />}
              onClick={() => requestDeleteLeads(Array.from(selectedIds))}
            >
              Delete Selected ({selectedIds.size})
            </Button>
          </div>
        </div>
      )}

      {/* Loading / Empty / Table States */}
      {loading && leads.length === 0 ? (
        <div className="py-12 text-center text-xs text-text-muted flex items-center justify-center gap-2 border border-border rounded-[8px]">
          <Loader2 size={16} className="animate-spin" />
          <span>Loading leads...</span>
        </div>
      ) : leads.length === 0 ? (
        <EmptyState
          icon={<Building2 size={20} />}
          title={hasActiveFilters ? "No matching leads found" : "No leads collected yet"}
          description={
            hasActiveFilters
              ? "Try clearing or adjusting your search query or filters."
              : "Run your first Google Maps, Meta Ads, or LinkedIn search above to discover and enrich business contacts."
          }
          actionLabel={hasActiveFilters ? undefined : "Start First Search"}
          actionHref={hasActiveFilters ? undefined : "/app/leads/google_maps"}
          actionIcon={hasActiveFilters ? undefined : <Plus size={14} />}
        />
      ) : (
        <div className="overflow-x-auto rounded-[8px] border border-border relative">
          {loading && (
            <div className="absolute inset-0 z-10 bg-surface/60 backdrop-blur-[1px] flex items-center justify-center">
              <Loader2 size={18} className="animate-spin text-primary" />
            </div>
          )}
          <table className="w-full text-left text-xs">
            <thead className="bg-bg-subtle border-b border-border text-text-muted font-medium">
              <tr>
                <th className="py-2.5 px-3 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all leads on this page"
                    checked={isAllPageSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = isPartialSelected;
                    }}
                    onChange={toggleSelectAll}
                    className="rounded border-border cursor-pointer"
                  />
                </th>
                <th className="py-2.5 px-3">Company</th>
                <th className="py-2.5 px-3">Email</th>
                <th className="py-2.5 px-3">Phone</th>
                <th className="py-2.5 px-3">Website</th>
                <th className="py-2.5 px-3">Rating</th>
                <th className="py-2.5 px-3">Location</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {leads.map((l) => {
                const isSelected = selectedIds.has(l.id);
                return (
                  <tr
                    key={l.id}
                    onClick={() => openDrawer(l)}
                    className={`hover:bg-surface-hover transition-colors cursor-pointer ${
                      isSelected ? "bg-primary/5" : ""
                    }`}
                  >
                    <td
                      className="py-2.5 px-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${l.company_name}`}
                        checked={isSelected}
                        onChange={() => toggleSelectOne(l.id)}
                        className="rounded border-border cursor-pointer"
                      />
                    </td>
                    <td className="py-2.5 px-3 font-medium text-text">
                      <div className="flex items-center gap-2">
                        <span>{l.company_name}</span>
                        <Badge variant="neutral" size="sm" className="text-[10px] capitalize">
                          {l.source.replace(/_/g, " ")}
                        </Badge>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      {l.email ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-text">{l.email}</span>
                          {Array.isArray(l.additional_emails) && l.additional_emails.length > 0 && (
                            <span
                              className="text-[10px] px-1.5 py-0.2 rounded border border-border bg-bg-subtle text-text-muted font-mono"
                              title={l.additional_emails.join(", ")}
                            >
                              +{l.additional_emails.length}
                            </span>
                          )}
                          <EmailVerificationBadge
                            verificationStatus={l.email_verification_status}
                            emailStatus={l.email_status}
                            emailSource={l.email_source}
                          />
                        </div>
                      ) : (
                        <span className="text-text-subtle italic">Not found</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-text-muted">{l.phone || l.phone_raw || "—"}</td>
                    <td className="py-2.5 px-3" onClick={(e) => e.stopPropagation()}>
                      {(() => {
                        if (!l.website) return <span className="text-text-subtle">-</span>;
                        const needsClean =
                          l.source === "meta_ads" || hasUnresolvedTemplatePlaceholder(l.website);
                        if (needsClean) {
                          const cleaned = cleanMetaAdUrl(l.website);
                          if (!cleaned) return <span className="text-text-subtle">-</span>;
                          return (
                            <a
                              href={cleaned.cleanUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={cleaned.cleanUrl}
                              className="text-text hover:underline flex items-center gap-1 max-w-[150px] truncate"
                            >
                              <Globe size={11} className="text-text-subtle shrink-0" />
                              <span className="truncate">{cleaned.domain}</span>
                            </a>
                          );
                        }
                        const href = l.website.startsWith("http") ? l.website : `https://${l.website}`;
                        return (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={href}
                            className="text-text hover:underline flex items-center gap-1 max-w-[150px] truncate"
                          >
                            <Globe size={11} className="text-text-subtle shrink-0" />
                            <span className="truncate">{l.website.replace(/^https?:\/\//, "")}</span>
                          </a>
                        );
                      })()}
                    </td>
                    <td className="py-2.5 px-3 font-medium text-text">
                      {l.rating ? (
                        <span className="inline-flex items-center gap-1">
                          <Star size={11} className="text-amber-500 fill-amber-500" />
                          {Number(l.rating).toFixed(1)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-text-muted">{l.city || l.address || "—"}</td>
                    <td
                      className="py-2.5 px-3 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDrawer(l)}
                          title="Edit lead"
                          aria-label={`Edit ${l.company_name}`}
                          className="p-1 rounded text-text-muted hover:text-text hover:bg-bg-subtle cursor-pointer"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => requestDeleteLeads([l.id])}
                          title="Delete lead"
                          aria-label={`Delete ${l.company_name}`}
                          className="p-1 rounded text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Server-side Pagination Bar */}
      {total > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border text-xs text-text-muted">
          <span>
            Showing{" "}
            <strong className="text-text">
              {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}
            </strong>{" "}
            of <strong className="text-text">{total.toLocaleString()}</strong> leads (Page {page} of{" "}
            {totalPages})
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              icon={<ChevronLeft size={13} />}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              rightIcon={<ChevronRight size={13} />}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Lead Detail & Edit Drawer */}
      {drawerLead && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit lead ${drawerLead.company_name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerLead(null);
          }}
        >
          <div className="w-full max-w-lg bg-surface border-l border-border h-full overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <Badge variant="neutral" size="sm" className="capitalize">
                    {drawerLead.source.replace(/_/g, " ")}
                  </Badge>
                  <EmailVerificationBadge
                    verificationStatus={drawerLead.email_verification_status}
                    emailStatus={drawerLead.email_status}
                    emailSource={drawerLead.email_source}
                  />
                </div>
                <h3 className="text-base font-bold text-text mt-2">{drawerLead.company_name}</h3>
                {drawerLead.collected_at && (
                  <p className="text-[11px] text-text-muted mt-0.5">
                    Collected {new Date(drawerLead.collected_at).toLocaleString()}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawerLead(null)}
                aria-label="Close drawer"
                className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-bg-subtle cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {editError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                {editError}
              </div>
            )}

            <form onSubmit={handleSaveDrawer} className="space-y-3.5 text-xs">
              <div>
                <label className="font-semibold text-text block mb-1">Company Name *</label>
                <input
                  type="text"
                  required
                  value={editForm.company_name}
                  onChange={(e) => setEditForm((f) => ({ ...f, company_name: e.target.value }))}
                  className="input w-full text-xs"
                />
              </div>

              <div>
                <label className="font-semibold text-text block mb-1">
                  Primary Email <span className="text-text-muted font-normal">(editing resets verification to unknown)</span>
                </label>
                <input
                  type="email"
                  value={editForm.email}
                  onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="contact@company.com"
                  className="input w-full text-xs font-mono"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-text block mb-1">Phone</label>
                  <input
                    type="text"
                    value={editForm.phone}
                    onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                    className="input w-full text-xs"
                  />
                </div>
                <div>
                  <label className="font-semibold text-text block mb-1">Lead Status</label>
                  <select
                    value={editForm.status}
                    onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}
                    className="input w-full text-xs"
                  >
                    {LEAD_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="font-semibold text-text block mb-1">Website</label>
                <input
                  type="text"
                  value={editForm.website}
                  onChange={(e) => setEditForm((f) => ({ ...f, website: e.target.value }))}
                  className="input w-full text-xs"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-text block mb-1">City</label>
                  <input
                    type="text"
                    value={editForm.city}
                    onChange={(e) => setEditForm((f) => ({ ...f, city: e.target.value }))}
                    className="input w-full text-xs"
                  />
                </div>
                <div>
                  <label className="font-semibold text-text block mb-1">Address</label>
                  <input
                    type="text"
                    value={editForm.address}
                    onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))}
                    className="input w-full text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="font-semibold text-text block mb-1">Notes</label>
                <textarea
                  rows={3}
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Add outreach notes..."
                  className="input w-full text-xs py-2"
                />
              </div>

              {(drawerLead.facebook_url || drawerLead.instagram_url || drawerLead.linkedin_url) && (
                <div className="pt-2 border-t border-border space-y-1.5">
                  <div className="font-semibold text-text">Social Links</div>
                  <div className="flex flex-wrap gap-2">
                    {drawerLead.facebook_url && (
                      <a
                        href={drawerLead.facebook_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline inline-flex items-center gap-1"
                      >
                        Facebook <ExternalLink size={11} />
                      </a>
                    )}
                    {drawerLead.instagram_url && (
                      <a
                        href={drawerLead.instagram_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline inline-flex items-center gap-1"
                      >
                        Instagram <ExternalLink size={11} />
                      </a>
                    )}
                    {drawerLead.linkedin_url && (
                      <a
                        href={drawerLead.linkedin_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline inline-flex items-center gap-1"
                      >
                        LinkedIn <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-4 border-t border-border">
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  icon={<Trash2 size={13} />}
                  onClick={() => requestDeleteLeads([drawerLead.id])}
                >
                  Delete Lead
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setDrawerLead(null)}
                  >
                    Close
                  </Button>
                  <Button type="submit" variant="primary" size="sm" loading={savingEdit}>
                    Save Changes
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Single & Bulk Delete Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={() => {
          if (!deleting) setDeleteDialogOpen(false);
        }}
        title={
          pendingDeleteIds.length === 1
            ? "Delete Lead"
            : `Delete ${pendingDeleteIds.length} Selected Leads`
        }
        description="This permanently removes the selected lead record(s) from your Gathered Leads table. Any already-sent campaign logs and monthly lead quota counts remain unchanged."
        confirmLabel={
          deleting
            ? "Deleting..."
            : pendingDeleteIds.length === 1
              ? "Delete Lead"
              : `Delete ${pendingDeleteIds.length} Leads`
        }
        confirmVariant="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
      >
        <div className="space-y-2.5 text-xs">
          {checkingDelete ? (
            <div className="flex items-center gap-2 text-text-muted">
              <Loader2 size={14} className="animate-spin" />
              <span>Checking running campaigns...</span>
            </div>
          ) : deleteConflicts && deleteConflicts.affectedLeadIds.length > 0 ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300 space-y-1"
            >
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  Warning: {deleteConflicts.affectedLeadIds.length} lead
                  {deleteConflicts.affectedLeadIds.length === 1 ? " is" : "s are"} queued in{" "}
                  {deleteConflicts.campaigns.length} running campaign
                  {deleteConflicts.campaigns.length === 1 ? "" : "s"}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed">
                Campaigns:{" "}
                <strong>{deleteConflicts.campaigns.map((c) => c.name).join(", ")}</strong>.
                Deleting will remove pending/queued sends for these leads from the queue, while
                preserving already-sent email logs and tracking events.
              </p>
            </div>
          ) : (
            <p className="text-text-muted">
              Any queued outreach recipients linked to {pendingDeleteIds.length === 1 ? "this lead" : "these leads"} will also be removed from the sending queue.
            </p>
          )}
        </div>
      </Dialog>

      {manageListsOpen && (
        <ManageListsDialog
          open={manageListsOpen}
          onClose={() => setManageListsOpen(false)}
          initialLists={lists}
          onListsChanged={(nextLists) => {
            setLists(nextLists);
            if (listFilter && !nextLists.some((l) => l.id === listFilter)) {
              setListFilter("");
              setPage(1);
            }
          }}
        />
      )}

      {addToListOpen && (
        <SaveToListDialog
          open={addToListOpen}
          onClose={() => setAddToListOpen(false)}
          leadIds={Array.from(selectedIds)}
          leadCountLabel={selectedIds.size}
          initialLists={lists}
          onSaved={(result) => {
            setLists((prev) => {
              const exists = prev.some((l) => l.id === result.list.id);
              return exists
                ? prev.map((l) => (l.id === result.list.id ? result.list : l))
                : [result.list, ...prev];
            });
            setNoticeMsg(
              result.addedCount > 0
                ? `Added ${result.addedCount} lead${result.addedCount === 1 ? "" : "s"} to list "${result.list.name}".`
                : `Selected leads are already in list "${result.list.name}".`
            );
            setSelectedIds(new Set());
          }}
        />
      )}
    </div>
  );
}
