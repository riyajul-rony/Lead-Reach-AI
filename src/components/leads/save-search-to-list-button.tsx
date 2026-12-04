"use client";

import React, { useState } from "react";
import { FolderPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SaveToListDialog, type SaveToListResult } from "./save-to-list-dialog";

export interface SaveSearchToListButtonProps {
  searchId: string;
  totalCount: number;
}

export function SaveSearchToListButton({
  searchId,
  totalCount,
}: SaveSearchToListButtonProps) {
  const [open, setOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  function handleSaved(result: SaveToListResult) {
    const addedText =
      result.addedCount > 0
        ? `Added ${result.addedCount} lead${result.addedCount === 1 ? "" : "s"}`
        : "All selected leads already in";
    setSavedNotice(
      result.addedCount > 0
        ? `${addedText} to "${result.list.name}"`
        : `All ${result.totalProcessed} leads already in "${result.list.name}"`
    );
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={totalCount === 0}
          leftIcon={<FolderPlus size={13} />}
          onClick={() => setOpen(true)}
        >
          Save to list
        </Button>
        {savedNotice && (
          <span className="text-xs font-medium text-emerald-400">
            {savedNotice}
          </span>
        )}
      </div>

      {open && (
        <SaveToListDialog
          open={open}
          onClose={() => setOpen(false)}
          searchId={searchId}
          leadCountLabel={totalCount}
          onSaved={handleSaved}
        />
      )}
    </>
  );
}
