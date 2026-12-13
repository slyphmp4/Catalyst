import { memo } from "react"
import { useStore } from "zustand"
import { FileText, RefreshCw, Save } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { formatBytes } from "@/utils/format-bytes"
import type { ServerFiles } from "@/stores/serverFiles"

export const QuickEditor = memo(function QuickEditor({ store }: { store: ServerFiles }) {
    const {
        path: selectedFilePath, meta: selectedFileMeta, content: fileContent, loading: fileLoading,
        dirty: fileDirty, saving: fileSaving, error: fileError,
    } = useStore(store, state => state.editor)
    const { open, edit, save } = store.getState()
    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between">
                <div>
                    <CardTitle>Quick Editor</CardTitle>
                    <CardDescription>
                        Edit server files without leaving the app
                    </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Reload file"
                        onClick={() => selectedFilePath && open(selectedFilePath, selectedFileMeta ?? undefined)}
                        disabled={!selectedFilePath || fileLoading || fileSaving}
                    >
                        <RefreshCw className="h-4 w-4" />
                    </Button>
                    <Button
                        className="bg-primary text-primary-foreground hover:bg-primary/90"
                        size="sm"
                        onClick={save}
                        disabled={!selectedFilePath || !fileDirty || fileSaving || fileLoading}
                    >
                        {fileSaving ? <Spinner className="mr-2" /> : <Save className="h-4 w-4 mr-1" />}
                        Save
                    </Button>
                </div>
            </CardHeader>
            <CardContent>
                {fileError && (
                    <Alert className="mb-4 border-destructive/30 bg-destructive/10">
                        <AlertTitle className="text-destructive">Editor error</AlertTitle>
                        <AlertDescription className="text-destructive/80">
                            {fileError}
                        </AlertDescription>
                    </Alert>
                )}
                {!selectedFilePath ? (
                    <div className="flex flex-col items-center justify-center gap-2 py-10 text-muted-foreground text-sm">
                        <FileText className="h-5 w-5" />
                        <span>Select a file to start editing</span>
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                            <span className="truncate">{selectedFilePath}</span>
                            {selectedFileMeta && (
                                <span>
                                    {formatBytes(selectedFileMeta.size)}
                                </span>
                            )}
                        </div>
                        <div className="console-surface rounded-xl border border-border">
                            {fileLoading ? (
                                <div className="flex items-center justify-center py-16">
                                    <Spinner className="text-primary" />
                                </div>
                            ) : (
                                <textarea
                                    aria-label={"Edit " + selectedFilePath}
                                    value={fileContent}
                                    onChange={event => edit(event.target.value)}
                                    spellCheck={false}
                                    className="h-[360px] w-full resize-none bg-transparent p-3 text-xs font-mono text-foreground/90 outline-none select-text"
                                />
                            )}
                        </div>
                        {fileDirty && (
                            <div className="text-[11px] text-primary">
                                Unsaved changes
                            </div>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
})
