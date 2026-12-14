"use client";

import { useMemo } from "react";

function buildSrcDoc(sanitizedHtml: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none';" />
  <style>
    html, body {
      margin: 0;
      padding: 14px 16px;
      background: #ffffff;
      color: #18181b;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 14px;
      line-height: 1.6;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    p { margin: 0 0 10px 0; }
    p:last-child { margin-bottom: 0; }
    blockquote {
      margin: 10px 0;
      padding-left: 12px;
      border-left: 2px solid #d4d4d8;
      color: #52525b;
    }
    a { color: #047857; text-decoration: underline; }
    pre { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 12px; }
    table { max-width: 100%; border-collapse: collapse; }
  </style>
</head>
<body>${sanitizedHtml}</body>
</html>`;
}

/**
 * Renders server-sanitized inbound HTML inside a fully locked-down sandboxed iframe.
 * sandbox="" disables scripts, same-origin access, forms, popups, and plugins.
 */
export function SandboxedEmailFrame({
  html,
  title = "Email message body",
}: {
  html: string;
  title?: string;
}) {
  const srcDoc = useMemo(() => buildSrcDoc(html), [html]);

  return (
    <div className="rounded-lg border border-border/80 bg-white overflow-hidden">
      <iframe
        title={title}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="w-full min-h-[200px] max-h-[540px] resize-y border-0 block"
      />
    </div>
  );
}
