import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Film,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { Badge, Card, ConfirmDialog, LoadingState, SectionTitle } from '../components/ui';
import {
  formatBytes,
  isSupportedDemoVideoFile,
  removePaystackDemoVideo,
  subscribeToPaystackDemoRecord,
  updatePaystackDemoMetadata,
  uploadPaystackDemoVideo,
} from '../services/paystackDemoService';

const PUBLIC_PAYSTACK_DEMO_URL = 'https://uncedo.bakayise.com/for-paystack';

function formatTimestamp(value) {
  if (!value) return 'Not uploaded yet';
  const parsed = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Not uploaded yet';
  return parsed.toLocaleString();
}

export default function PaystackDemoUploadPage() {
  const fileInputRef = useRef(null);
  const uploadTaskRef = useRef(null);

  const [record, setRecord] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedFile, setSelectedFile] = useState(null);
  const [title, setTitle] = useState('End-to-end platform screen recording');
  const [description, setDescription] = useState(
    'Web catalog · WhatsApp booking · Paystack checkout & split payout',
  );
  const [uploadProgress, setUploadProgress] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isSavingMeta, setIsSavingMeta] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    const unsubscribe = subscribeToPaystackDemoRecord(
      (nextRecord) => {
        setRecord(nextRecord);
        if (nextRecord) {
          setTitle((prev) => (nextRecord.title ? nextRecord.title : prev));
          setDescription((prev) => (nextRecord.description ? nextRecord.description : prev));
        }
        setIsLoading(false);
      },
      (error) => {
        setErrorMessage(error?.message || 'Unable to load walkthrough video settings.');
        setIsLoading(false);
      },
    );
    return () => unsubscribe();
  }, []);

  const handleFilePicked = (file) => {
    setStatusMessage('');
    setErrorMessage('');
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!isSupportedDemoVideoFile(file)) {
      setSelectedFile(null);
      setErrorMessage('Please choose a valid MP4, WebM, or MOV video file.');
      return;
    }
    setSelectedFile(file);
  };

  const handleUploadSubmit = async (event) => {
    event.preventDefault();
    if (!selectedFile) {
      setErrorMessage('Select a video file first before uploading.');
      return;
    }

    setIsUploading(true);
    setErrorMessage('');
    setStatusMessage('');
    setUploadProgress({ percent: 0, bytesTransferred: 0, totalBytes: selectedFile.size || 0 });

    try {
      await uploadPaystackDemoVideo({
        file: selectedFile,
        title,
        description,
        previousObjectPath: record?.objectPath || '',
        onProgress: (progress) => setUploadProgress(progress),
        onTaskCreated: (task) => {
          uploadTaskRef.current = task;
        },
      });
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setStatusMessage(
        'Walkthrough video uploaded to Firebase Storage and published to uncedo.bakayise.com/for-paystack.',
      );
    } catch (error) {
      if (String(error?.code || '').toLowerCase() === 'storage/canceled') {
        setStatusMessage('Upload canceled.');
      } else {
        setErrorMessage(error?.message || 'Unable to upload walkthrough video to Firebase.');
      }
    } finally {
      uploadTaskRef.current = null;
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  const handleCancelUpload = () => {
    if (uploadTaskRef.current && typeof uploadTaskRef.current.cancel === 'function') {
      uploadTaskRef.current.cancel();
    }
  };

  const handleSaveMetadataOnly = async () => {
    setIsSavingMeta(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      await updatePaystackDemoMetadata({ title, description });
      setStatusMessage('Video title and caption updated in Firestore.');
    } catch (error) {
      setErrorMessage(error?.message || 'Unable to update walkthrough video details.');
    } finally {
      setIsSavingMeta(false);
    }
  };

  const handleRemoveConfirmed = async () => {
    setIsRemoving(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      await removePaystackDemoVideo({ objectPath: record?.objectPath || '' });
      setConfirmRemoveOpen(false);
      setStatusMessage('Walkthrough video removed from Firebase Storage.');
    } catch (error) {
      setErrorMessage(error?.message || 'Unable to remove walkthrough video.');
    } finally {
      setIsRemoving(false);
    }
  };

  const hasPublishedVideo = Boolean(record?.videoUrl);

  return (
    <div className="space-y-6">
      <Card>
        <SectionTitle
          eyebrow="Public demo & activation"
          title="Paystack walkthrough video"
          description="Any admin can upload or replace the Paystack activation walkthrough video here. The customer website at /for-paystack streams directly from Firebase Storage without bundling video files in site assets."
          action={(
            <a
              href={PUBLIC_PAYSTACK_DEMO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-white/10"
            >
              <span>Open /for-paystack</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        />

        {statusMessage ? (
          <div className="mb-4 flex items-center gap-2.5 rounded-[20px] border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm font-semibold text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        ) : null}

        {errorMessage ? (
          <div className="mb-4 flex items-center gap-2.5 rounded-[20px] border border-rose-400/25 bg-rose-400/10 px-4 py-3 text-sm font-semibold text-rose-200" role="alert">
            <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}

        {isLoading ? <LoadingState label="Loading Firebase walkthrough video state..." /> : null}

        {!isLoading ? (
          <div className="grid w-full min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
            {/* Left: Upload & Metadata Form */}
            <Card className="bg-white/5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand-soft/80">
                    Upload to Firebase
                  </p>
                  <h3 className="mt-1 text-lg font-bold text-white">
                    {hasPublishedVideo ? 'Replace or update video' : 'Upload walkthrough video'}
                  </h3>
                </div>
                <Badge tone={hasPublishedVideo ? 'success' : 'warning'}>
                  {hasPublishedVideo ? 'Published' : 'Missing video'}
                </Badge>
              </div>

              <form onSubmit={handleUploadSubmit} className="mt-5 space-y-4">
                <div className="space-y-2">
                  <span className="block text-xs font-bold uppercase tracking-[0.16em] text-ink-300">
                    Video file (MP4, WebM, MOV)
                  </span>
                  <div
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (isUploading) return;
                      const dropped = event.dataTransfer?.files?.[0];
                      if (dropped) handleFilePicked(dropped);
                    }}
                    className="rounded-[22px] border border-dashed border-white/20 bg-white/[0.03] p-5 text-center transition hover:border-brand/50"
                  >
                    <UploadCloud className="mx-auto h-8 w-8 text-brand-soft" aria-hidden="true" />
                    <p className="mt-3 text-sm font-semibold text-white">
                      {selectedFile
                        ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                        : 'Drag and drop your screen recording here, or choose a file'}
                    </p>
                    <p className="mt-1 text-xs text-ink-300">
                      Resumable direct upload to Firebase Storage for reliable large-file delivery.
                    </p>

                    <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
                        disabled={isUploading}
                        onChange={(event) => handleFilePicked(event.target.files?.[0] || null)}
                        className="sr-only"
                        id="paystack-demo-file-input"
                      />
                      <label
                        htmlFor="paystack-demo-file-input"
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-2xl border border-white/15 bg-white/10 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-white/15 ${
                          isUploading ? 'pointer-events-none opacity-50' : ''
                        }`}
                      >
                        <Film className="h-4 w-4" aria-hidden="true" />
                        <span>{selectedFile ? 'Choose another file' : 'Choose video file'}</span>
                      </label>
                    </div>
                  </div>
                </div>

                <label className="block space-y-2">
                  <span className="text-xs font-bold uppercase tracking-[0.16em] text-ink-300">
                    Player heading
                  </span>
                  <input
                    type="text"
                    value={title}
                    disabled={isUploading}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="End-to-end platform screen recording"
                    className="w-full rounded-2xl border border-white/15 bg-ink-900/70 px-4 py-3 text-sm text-white placeholder:text-ink-400 focus:border-brand focus:outline-none"
                  />
                </label>

                <label className="block space-y-2">
                  <span className="text-xs font-bold uppercase tracking-[0.16em] text-ink-300">
                    Subtitle caption
                  </span>
                  <input
                    type="text"
                    value={description}
                    disabled={isUploading}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="Web catalog · WhatsApp booking · Paystack checkout & split payout"
                    className="w-full rounded-2xl border border-white/15 bg-ink-900/70 px-4 py-3 text-sm text-white placeholder:text-ink-400 focus:border-brand focus:outline-none"
                  />
                </label>

                {isUploading && uploadProgress ? (
                  <div className="space-y-2 rounded-2xl border border-brand/25 bg-brand/10 p-4">
                    <div className="flex items-center justify-between text-xs font-semibold text-white">
                      <span>Uploading to Firebase Storage...</span>
                      <span className="tabular-nums">
                        {uploadProgress.percent}% ({formatBytes(uploadProgress.bytesTransferred)} /{' '}
                        {formatBytes(uploadProgress.totalBytes)})
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-white/15">
                      <div
                        className="h-full rounded-full bg-brand transition-all duration-150"
                        style={{ width: `${uploadProgress.percent}%` }}
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleCancelUpload}
                        className="text-xs font-bold text-rose-200 hover:text-rose-100"
                      >
                        Cancel upload
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <button
                    type="submit"
                    disabled={isUploading || !selectedFile}
                    className="inline-flex items-center gap-2 rounded-2xl bg-brand px-5 py-3 text-sm font-bold text-white shadow-lg shadow-brand/20 transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <UploadCloud className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {isUploading
                        ? 'Uploading...'
                        : hasPublishedVideo
                          ? 'Upload & replace video'
                          : 'Upload & publish video'}
                    </span>
                  </button>

                  {hasPublishedVideo ? (
                    <button
                      type="button"
                      disabled={isUploading || isSavingMeta}
                      onClick={handleSaveMetadataOnly}
                      className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-bold text-white transition hover:bg-white/10 disabled:opacity-50"
                    >
                      <span>{isSavingMeta ? 'Saving...' : 'Save text only'}</span>
                    </button>
                  ) : null}
                </div>
              </form>
            </Card>

            {/* Right: Live Firebase Video Preview & Record Info */}
            <Card className="bg-white/5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand-soft/80">
                    Current live feed
                  </p>
                  <h3 className="mt-1 text-lg font-bold text-white">
                    {record?.title || 'No video published yet'}
                  </h3>
                </div>

                {hasPublishedVideo ? (
                  <button
                    type="button"
                    disabled={isUploading || isRemoving}
                    onClick={() => setConfirmRemoveOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                ) : null}
              </div>

              {hasPublishedVideo ? (
                <div className="mt-4 space-y-4">
                  <div className="overflow-hidden rounded-2xl border border-white/10 bg-black">
                    <video
                      key={record.videoUrl}
                      src={record.videoUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="max-h-[360px] w-full bg-black object-contain"
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                      <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ink-300">
                        File name &amp; size
                      </p>
                      <p className="mt-1.5 truncate text-xs font-semibold text-white">
                        {record.fileName || 'Uploaded video'}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-300 tabular-nums">
                        {formatBytes(record.fileSizeBytes)}
                      </p>
                    </div>

                    <div className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                      <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-ink-300">
                        Last updated by
                      </p>
                      <p className="mt-1.5 truncate text-xs font-semibold text-white">
                        {record.updatedByEmail || 'Admin'}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-300">
                        {formatTimestamp(record.updatedAt)}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-5 rounded-[22px] border border-dashed border-white/15 bg-white/[0.02] p-8 text-center">
                  <Film className="mx-auto h-9 w-9 text-ink-400" aria-hidden="true" />
                  <p className="mt-3 text-sm font-semibold text-white">
                    No walkthrough video uploaded yet
                  </p>
                  <p className="mt-1.5 text-xs leading-5 text-ink-300">
                    Upload your MP4 recording on the left to stream it live on{' '}
                    <span className="font-mono text-ink-200">/for-paystack</span> from Firebase
                    Storage.
                  </p>
                </div>
              )}
            </Card>
          </div>
        ) : null}
      </Card>

      <ConfirmDialog
        open={confirmRemoveOpen}
        title="Remove walkthrough video?"
        description="This deletes the video file from Firebase Storage and removes it from the public /for-paystack page until an admin uploads a new recording."
        confirmLabel="Remove video"
        isBusy={isRemoving}
        onConfirm={handleRemoveConfirmed}
        onCancel={() => setConfirmRemoveOpen(false)}
      />
    </div>
  );
}
