"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface NewSocialCampaignButtonProps {
  href: string;
  label?: string;
  loadingLabel?: string;
  disabled?: boolean;
  title?: string;
}

export function NewSocialCampaignButton({
  href,
  label = "New Campaign",
  loadingLabel = "Opening...",
  disabled = false,
  title,
}: NewSocialCampaignButtonProps) {
  const router = useRouter();
  const [navigating, setNavigating] = useState(false);
  const navigatingRef = useRef(false);

  useEffect(() => {
    if (disabled) return;
    try {
      router.prefetch(href);
    } catch {
      // Ignore prefetch errors in non-router test contexts
    }
  }, [router, href, disabled]);

  useEffect(() => {
    return () => {
      navigatingRef.current = false;
    };
  }, []);

  const handleClick = () => {
    if (disabled || navigatingRef.current) return;
    navigatingRef.current = true;
    setNavigating(true);
    router.push(href);
    // Safety release if navigation stalls or is cancelled
    setTimeout(() => {
      navigatingRef.current = false;
      setNavigating(false);
    }, 8000);
  };

  return (
    <Button
      type="button"
      variant="primary"
      size="sm"
      loading={navigating}
      disabled={disabled || navigating}
      aria-busy={navigating}
      icon={<Plus size={14} />}
      title={title}
      onClick={handleClick}
    >
      {navigating ? loadingLabel : label}
    </Button>
  );
}
