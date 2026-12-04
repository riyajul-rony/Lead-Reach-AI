import React from "react";
import Link from "next/link";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { Card, CardHeader, CardTitle, CardContent, Badge, Button } from "@/components/ui";
import type { DashboardAlert } from "@/server/dashboard/alerts";

export function DashboardAlertsPanel({ alerts }: { alerts: DashboardAlert[] }) {
  const errorCount = alerts.filter((a) => a.severity === "error").length;
  const warningCount = alerts.filter((a) => a.severity === "warning").length;

  const badgeVariant = errorCount > 0 ? "danger" : warningCount > 0 ? "warning" : alerts.length > 0 ? "neutral" : "success";
  const badgeText =
    alerts.length === 0
      ? "All Clear"
      : `${alerts.length} Alert${alerts.length === 1 ? "" : "s"}`;

  return (
    <Card className="transition-colors duration-150 hover:border-borderStrong">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <CardTitle>Approvals &amp; Alerts</CardTitle>
        <Badge variant={badgeVariant} size="sm" dot>
          {badgeText}
        </Badge>
      </CardHeader>
      <CardContent>
        {alerts.length > 0 ? (
          <div className="space-y-2.5">
            {alerts.map((alert) => {
              const borderClass =
                alert.severity === "error"
                  ? "border-rose-500/40 bg-rose-500/5"
                  : alert.severity === "warning"
                  ? "border-amber-500/40 bg-amber-500/5"
                  : "border-border bg-bg-subtle";

              const Icon =
                alert.severity === "error"
                  ? AlertCircle
                  : alert.severity === "warning"
                  ? AlertTriangle
                  : Info;

              const iconColor =
                alert.severity === "error"
                  ? "text-rose-400"
                  : alert.severity === "warning"
                  ? "text-amber-400"
                  : "text-text-subtle";

              return (
                <div
                  key={alert.id}
                  className={`flex items-center justify-between gap-3 p-3 rounded-[6px] border text-xs ${borderClass}`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Icon size={15} className={`mt-0.5 shrink-0 ${iconColor}`} />
                    <div className="min-w-0">
                      <p className="font-semibold text-text">{alert.title}</p>
                      <p className="text-text-muted mt-0.5 leading-relaxed">{alert.description}</p>
                    </div>
                  </div>
                  <Link href={alert.actionHref} className="shrink-0">
                    <Button
                      variant={alert.severity === "error" ? "primary" : "secondary"}
                      size="sm"
                    >
                      {alert.actionLabel}
                    </Button>
                  </Link>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex items-center gap-2.5 text-xs text-text-muted p-2">
            <div className="w-6 h-6 rounded-full bg-[var(--brand-emerald-subtle)] border border-[var(--brand-emerald-border)] flex items-center justify-center text-[var(--badge-success-text)] shrink-0">
              <CheckCircle2 size={13} strokeWidth={2} />
            </div>
            <span>All queues and scheduled campaigns are operating within normal parameters.</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
