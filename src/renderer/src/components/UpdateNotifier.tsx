import { useState } from "react";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { UpdateCheckResult } from "@shared/types";

export function UpdateNotifier({ updateInfo }: { updateInfo: UpdateCheckResult }) {
    const [open, setOpen] = useState(true);

    const handleUpdate = () => {
        if (updateInfo?.releaseUrl && window.context?.openExternal) {
            window.context.openExternal(updateInfo.releaseUrl);
        }
        setOpen(false);
    };

    return (
        <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogContent className="flex max-h-[80vh] flex-col border-border bg-popover">
                <AlertDialogHeader className="shrink-0">
                    <AlertDialogTitle>Update available</AlertDialogTitle>
                    <AlertDialogDescription asChild>
                        <div className="space-y-2">
                            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                <span>Installed {updateInfo.currentVersion}</span>
                                <span aria-hidden="true">→</span>
                                <span className="font-medium text-foreground">Latest {updateInfo.latestVersion}</span>
                            </p>
                            {(updateInfo.releaseName || updateInfo.publishedAt) && (
                                <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-5">
                                    {updateInfo.releaseName && <span>{updateInfo.releaseName}</span>}
                                    {updateInfo.publishedAt && <time dateTime={updateInfo.publishedAt}>
                                        {updateInfo.publishedAt.slice(0, 10)}
                                    </time>}
                                </p>
                            )}
                        </div>
                    </AlertDialogDescription>
                </AlertDialogHeader>

                {updateInfo.releaseNotes ? (
                    <div className="min-h-20 max-h-[40vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-muted/30 p-4 text-sm leading-[1.55] text-muted-foreground">
                        {updateInfo.releaseNotes}
                    </div>
                ) : updateInfo.changelog && updateInfo.changelog.length > 0 ? (
                    <div className="max-h-[40vh] min-h-20 space-y-4 overflow-y-auto pr-2">
                        {updateInfo.changelog.map((entry) => (
                            <div key={entry.version} className="space-y-1.5">
                                <h4 className="text-sm font-semibold text-foreground">
                                    v{entry.version}
                                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                                        {entry.date}
                                        {entry.title ? ` - ${entry.title}` : ""}
                                    </span>
                                </h4>
                                <ul className="list-outside list-disc space-y-1 pl-5 text-sm leading-[1.5] text-muted-foreground">
                                    {entry.changes.map((change, i) => (
                                        <li key={i}>{change}</li>
                                    ))}
                                </ul>
                            </div>
                        ))}
                    </div>
                ) : null}

                <AlertDialogFooter className="shrink-0">
                    <AlertDialogCancel className="border-border bg-transparent text-foreground hover:bg-muted">
                        Later
                    </AlertDialogCancel>
                    <AlertDialogAction onClick={handleUpdate}>
                        Download
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
