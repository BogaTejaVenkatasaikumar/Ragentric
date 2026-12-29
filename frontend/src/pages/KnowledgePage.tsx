import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  UploadCloud,
  FileText,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  Database,
  HelpCircle,
  X
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { Modal } from '../components/Modal';
import { useToast } from '../components/ToastProvider';
import { apiGetCached, apiRequest, DocumentItem, FAQItem, Agent, KnowledgeGapItem } from '../api/client';

export const KnowledgePage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const { showToast } = useToast();
  const [isDragging, setIsDragging] = useState(false);
  const [agent, setAgent] = useState<Agent | null>(() => {
    try {
      const s = sessionStorage.getItem(`ragentric_agent_${agentId}`);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  });
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    action: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [documents, setDocuments] = useState<DocumentItem[]>(() => {
    try {
      const s = sessionStorage.getItem(`ragentric_docs_${agentId}`);
      return s ? JSON.parse(s) : [];
    } catch {
      return [];
    }
  });
  const [faqs, setFaqs] = useState<FAQItem[]>(() => {
    try {
      const s = sessionStorage.getItem(`ragentric_faqs_${agentId}`);
      return s ? JSON.parse(s) : [];
    } catch {
      return [];
    }
  });
  const [gaps, setGaps] = useState<KnowledgeGapItem[]>(() =>
    agentId ? apiGetCached<KnowledgeGapItem[]>(`/agents/${agentId}/knowledge-gaps?status=open`) || [] : []
  );
  const [resolvingGapId, setResolvingGapId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(() => !sessionStorage.getItem(`ragentric_docs_${agentId}`));

  // FAQ Modal state
  const [isFaqModalOpen, setIsFaqModalOpen] = useState(false);
  const [editingFaqId, setEditingFaqId] = useState<string | null>(null);
  const [faqQuestion, setFaqQuestion] = useState('');
  const [faqAnswer, setFaqAnswer] = useState('');
  const [faqSubmitting, setFaqSubmitting] = useState(false);
  const [faqError, setFaqError] = useState<string | null>(null);

  // Upload state
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string>('');
  const [uploadError, setUploadError] = useState<string | null>(null);

  const fetchKnowledge = async () => {
    try {
      const [agentData, docsData, faqsData, gapsData] = await Promise.all([
        apiRequest<Agent>(`/agents/${agentId}`),
        apiRequest<DocumentItem[]>(`/agents/${agentId}/documents`),
        apiRequest<FAQItem[]>(`/agents/${agentId}/faqs`),
        apiRequest<KnowledgeGapItem[]>(`/agents/${agentId}/knowledge-gaps?status=open`).catch(() => []),
      ]);
      setAgent(agentData);
      setDocuments(docsData || []);
      setFaqs(faqsData || []);
      setGaps(gapsData || []);
      try {
        sessionStorage.setItem(`ragentric_agent_${agentId}`, JSON.stringify(agentData));
        sessionStorage.setItem(`ragentric_docs_${agentId}`, JSON.stringify(docsData || []));
        sessionStorage.setItem(`ragentric_faqs_${agentId}`, JSON.stringify(faqsData || []));
      } catch {}
    } catch (err: any) {
      console.error('Failed to load knowledge:', err);
      if (err?.message?.includes('not found') || err?.message?.includes('404')) {
        setDocuments([]);
        setFaqs([]);
        try {
          sessionStorage.removeItem(`ragentric_docs_${agentId}`);
          sessionStorage.removeItem(`ragentric_faqs_${agentId}`);
        } catch {}
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (agentId) fetchKnowledge();
  }, [agentId]);

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setIsUploading(true);
    setUploadError(null);
    let uploadedCount = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setUploadProgress(`Uploading ${i + 1} of ${files.length}: ${file.name}...`);
        const formData = new FormData();
        formData.append('file', file);
        await apiRequest(`/agents/${agentId}/documents`, {
          method: 'POST',
          body: formData,
        });
        uploadedCount++;
        await fetchKnowledge();
      }
      showToast(
        uploadedCount === 1
          ? `Uploaded "${files[0].name}" and indexed it.`
          : `Uploaded ${uploadedCount} documents and indexed them.`
      );
    } catch (err: any) {
      await fetchKnowledge();
      const msg = err.message || 'File upload failed. Ensure files are supported documents.';
      setUploadError(msg);
      showToast(msg, 'error');
    } finally {
      setIsUploading(false);
      setUploadProgress('');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const files = Array.from(e.target.files);
    e.target.value = '';
    await uploadFiles(files);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isUploading) return;
    const files = Array.from(e.dataTransfer.files || []);
    await uploadFiles(files);
  };

  const handleDeleteDocument = (docId: string) => {
    setPendingConfirm({
      title: 'Delete Document?',
      message: 'Vector chunks and response caches for this document will be permanently removed.',
      confirmLabel: 'Delete Document',
      action: async () => {
        const updatedDocs = documents.filter((d) => d.id !== docId);
        setDocuments(updatedDocs);
        try {
          sessionStorage.setItem(`ragentric_docs_${agentId}`, JSON.stringify(updatedDocs));
        } catch {}

        try {
          await apiRequest(`/agents/${agentId}/documents/${docId}`, {
            method: 'DELETE',
          });
          await fetchKnowledge();
        } catch (err: any) {
          console.warn('Backend delete document note:', err.message);
          await fetchKnowledge();
        }
      },
    });
  };

  const handlePurgeAll = () => {
    setPendingConfirm({
      title: 'Purge All Knowledge?',
      message: 'This will permanently delete ALL documents, FAQs, vector chunks, and response cache for this agent. This cannot be undone.',
      confirmLabel: 'Delete Everything',
      action: async () => {
        setDocuments([]);
        setFaqs([]);
        try {
          sessionStorage.removeItem(`ragentric_docs_${agentId}`);
          sessionStorage.removeItem(`ragentric_faqs_${agentId}`);
        } catch {}

        try {
          await apiRequest(`/agents/${agentId}/purge-all`, {
            method: 'DELETE',
          });
          await fetchKnowledge();
        } catch (err: any) {
          console.warn('Backend purge-all note:', err.message);
          await fetchKnowledge();
        }
      },
    });
  };

  const handleSaveFaq = async (e: React.FormEvent) => {
    e.preventDefault();
    setFaqSubmitting(true);
    setFaqError(null);
    try {
      if (resolvingGapId) {
        await apiRequest(`/agents/${agentId}/knowledge-gaps/${resolvingGapId}/convert-to-faq`, {
          method: 'POST',
          body: JSON.stringify({ question: faqQuestion, answer: faqAnswer }),
        });
      } else if (editingFaqId) {
        await apiRequest(`/agents/${agentId}/faqs/${editingFaqId}`, {
          method: 'PATCH',
          body: JSON.stringify({ question: faqQuestion, answer: faqAnswer }),
        });
      } else {
        await apiRequest(`/agents/${agentId}/faqs`, {
          method: 'POST',
          body: JSON.stringify({ question: faqQuestion, answer: faqAnswer }),
        });
      }
      setIsFaqModalOpen(false);
      setEditingFaqId(null);
      setResolvingGapId(null);
      setFaqQuestion('');
      setFaqAnswer('');
      await fetchKnowledge();
    } catch (err: any) {
      setFaqError(err.message || 'Failed to save FAQ.');
    } finally {
      setFaqSubmitting(false);
    }
  };

  const handleDismissGap = async (gapId: string) => {
    setGaps((prev) => prev.filter((g) => g.id !== gapId));
    try {
      await apiRequest(`/agents/${agentId}/knowledge-gaps/${gapId}/dismiss`, {
        method: 'POST',
      });
    } catch {
      await fetchKnowledge();
    }
  };

  const formatGapReason = (reason: string) => {
    if (reason === 'negative_csat') return 'Negative Rating';
    if (reason === 'numerical_guardrail') return 'Guardrail Blocked';
    if (reason === 'fallback_reply') return 'Fallback Reply';
    return 'No KB Match';
  };

  const handleDeleteFaq = (faqId: string) => {
    setPendingConfirm({
      title: 'Delete FAQ?',
      message: 'This FAQ entry will be removed from your agent’s approved knowledge.',
      confirmLabel: 'Delete FAQ',
      action: async () => {
        setFaqError(null);
        try {
          await apiRequest(`/agents/${agentId}/faqs/${faqId}`, {
            method: 'DELETE',
          });
          await fetchKnowledge();
        } catch (err: any) {
          setFaqError(err.message || 'Failed to delete FAQ.');
        }
      },
    });
  };

  return (
    <Layout>
      <div className="max-w-5xl mx-auto space-y-6 font-sans">
        <div>
          <Link
            to={`/dashboard/agents/${agentId}`}
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
          </Link>
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold font-heading text-[#15112B]">Company Knowledge Base</h1>
              <p className="text-xs text-[#5B586F] mt-1 font-normal">
                Upload approved documents, policies, price sheets, and FAQs. The agent answers customer inquiries strictly from this data.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold border ${
                  documents.length > 0 || faqs.length > 0
                    ? 'bg-[#EAF6EE] text-[#178A5B] border-[#B8E3CA]'
                    : 'bg-[#FFF6E5] text-[#C47D00] border-[#FFE3A8]'
                }`}
              >
                {documents.length > 0 || faqs.length > 0 ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-[#178A5B]" />
                    Knowledge Active ({documents.length} docs &bull; {faqs.length} FAQs)
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-4 h-4 text-[#C47D00]" />
                    No Knowledge Uploaded Yet
                  </>
                )}
              </span>
              {(documents.length > 0 || faqs.length > 0) && (
                <button
                  type="button"
                  onClick={handlePurgeAll}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 transition cursor-pointer"
                  title="Purge all documents, vector chunks, FAQs, and cache"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-600" />
                  Purge All Knowledge &amp; Cache
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Upload Box */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-2 mb-2">
            <Database className="w-4 h-4 text-[#15112B]" />
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
              Upload Business Documents
            </h2>
          </div>
          <p className="text-xs text-[#5B586F] mb-6 font-normal">
            Upload PDF guidelines, manuals, pricing tables, or markdown documents. Fast text extraction parses sections, tables, and policy bullet points into dense vector chunks.
          </p>

          {uploadError && (
            <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{uploadError}</span>
            </div>
          )}

          <div
            onDragEnter={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!isUploading) setIsDragging(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!isUploading) setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDragging(false);
            }}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-2xl p-8 text-center transition ${
              isDragging
                ? 'border-[#FF6B4A] bg-[#FFF6F3]'
                : 'border-[#E3E4EA] hover:border-[#15112B] bg-[#F5F5F8]'
            }`}
          >
            <UploadCloud className={`w-10 h-10 mx-auto mb-3 transition ${isDragging ? 'text-[#FF6B4A] scale-105' : 'text-[#5B586F]'}`} />
            <label className="cursor-pointer">
              <span className="text-xs font-semibold text-[#15112B] hover:underline">
                {isUploading
                  ? uploadProgress || 'Extracting text and chunking embeddings...'
                  : isDragging
                  ? 'Drop files to upload now'
                  : 'Drag & drop files here, or click to select from your device'}
              </span>
              <input
                type="file"
                multiple
                accept=".pdf,.txt,.md,.csv,.xlsx,.xls"
                disabled={isUploading}
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
            <p className="text-[11px] text-[#5B586F] mt-1 font-normal">
              Supported: PDF, TXT, MD, CSV, XLSX, XLS (max 100 MB per file by default)
            </p>
          </div>

          {/* Uploaded Documents List */}
          <div className="mt-7">
            <h3 className="text-xs font-semibold text-[#15112B] uppercase tracking-wider mb-3 font-heading">
              Indexed Documents ({documents.length})
            </h3>
            {documents.length === 0 ? (
              <p className="text-xs text-[#5B586F] italic py-2 font-normal">No files uploaded yet.</p>
            ) : (
              <div className="divide-y divide-[#E3E4EA] border border-[#E3E4EA] rounded-xl overflow-hidden bg-white">
                {documents.map((doc) => (
                  <div key={doc.id} className="p-4 flex items-center justify-between gap-4 hover:bg-[#F5F5F8] transition">
                    <div className="flex items-center gap-3.5">
                      <FileText className="w-5 h-5 text-[#15112B] shrink-0" />
                      <div>
                        <span className="text-xs font-semibold text-[#15112B] block">
                          {doc.filename}
                        </span>
                        <span className="text-[10px] text-[#5B586F] font-mono">
                          {(doc.size_bytes / 1024).toFixed(1)} KB &bull; Status: {doc.processing_status}
                        </span>
                      </div>
                    </div>

                    <button
                      onClick={() => handleDeleteDocument(doc.id)}
                      className="p-2 rounded-xl text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                      title="Delete document"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Top Unanswered Questions (Knowledge Gaps → 1-Click FAQ) */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-5">
            <div>
              <div className="flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-[#FF6B4A]" />
                <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
                  Top Unanswered Questions ({gaps.length})
                </h2>
              </div>
              <p className="text-xs text-[#5B586F] mt-0.5 font-normal">
                Fallback, guardrail-blocked, and thumbs-down questions are clustered automatically. Convert them into verified FAQs in one click.
              </p>
            </div>
          </div>

          {gaps.length === 0 ? (
            <div className="p-5 rounded-xl bg-[#F5F5F8] border border-[#E3E4EA] text-xs text-[#5B586F]">
              No open knowledge gaps right now. Unanswered questions from live chats will appear here automatically.
            </div>
          ) : (
            <div className="space-y-3">
              {gaps.map((gap) => (
                <div
                  key={gap.id}
                  className="p-4 rounded-xl border border-[#E3E4EA] bg-[#FAFAFC] flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[#15112B]">
                        {gap.canonical_question}
                      </span>
                      <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-[#FFF6F3] text-[#E5532F] border border-[#F6CFC3]">
                        Asked {gap.hit_count}×
                      </span>
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-white text-[#5B586F] border border-[#E3E4EA]">
                        {formatGapReason(gap.reason)}
                      </span>
                    </div>
                    {gap.sample_questions && gap.sample_questions.length > 1 && (
                      <p className="text-[11px] text-[#5B586F] truncate">
                        Similar: {gap.sample_questions.slice(1, 3).join(' • ')}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFaqId(null);
                        setResolvingGapId(gap.id);
                        setFaqQuestion(gap.canonical_question);
                        setFaqAnswer('');
                        setFaqError(null);
                        setIsFaqModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add as FAQ
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDismissGap(gap.id)}
                      className="p-1.5 rounded-lg text-[#5B586F] hover:text-[#15112B] hover:bg-[#E9E9F0] transition cursor-pointer"
                      title="Dismiss gap"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* FAQ Management Section */}
        <div className="rounded-2xl border border-[#E3E4EA] bg-white p-6 sm:p-8 shadow-sm">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#15112B] font-heading">
                Verified Frequently Asked Questions ({faqs.length})
              </h2>
              <p className="text-xs text-[#5B586F] mt-0.5 font-normal">
                Exact question-and-answer pairs indexed directly for high-confidence instant retrieval.
              </p>
            </div>
            <button
              onClick={() => {
                setEditingFaqId(null);
                setResolvingGapId(null);
                setFaqQuestion('');
                setFaqAnswer('');
                setIsFaqModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add FAQ
            </button>
          </div>

          {faqError && (
            <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center justify-between gap-2 font-medium">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{faqError}</span>
              </div>
              <button type="button" onClick={() => setFaqError(null)} className="text-[11px] underline cursor-pointer">
                Dismiss
              </button>
            </div>
          )}

          {faqs.length === 0 ? (
            <p className="text-xs text-[#5B586F] italic py-4 font-normal">No FAQs added yet.</p>
          ) : (
            <div className="space-y-3">
              {faqs.map((faq) => (
                <div
                  key={faq.id}
                  className="p-4 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] flex items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 flex-1">
                    <span className="text-xs font-semibold text-[#15112B] block">Q: {faq.question}</span>
                    <span className="text-xs text-[#5B586F] block leading-relaxed font-normal">
                      A: {faq.answer}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => {
                        setEditingFaqId(faq.id);
                        setFaqQuestion(faq.question);
                        setFaqAnswer(faq.answer);
                        setIsFaqModalOpen(true);
                      }}
                      className="text-xs font-medium text-[#15112B] hover:text-[#FF6B4A] px-2 py-1 rounded-lg transition cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => handleDeleteFaq(faq.id)}
                      className="p-1.5 rounded-lg text-[#5B586F] hover:text-red-600 hover:bg-red-50 transition cursor-pointer"
                      title="Delete FAQ"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Add / Edit FAQ Modal */}
      <Modal
        isOpen={isFaqModalOpen}
        onClose={() => {
          setIsFaqModalOpen(false);
          setResolvingGapId(null);
        }}
        title={resolvingGapId ? 'Convert Knowledge Gap to FAQ' : editingFaqId ? 'Edit FAQ Entry' : 'Add New FAQ'}
      >
        <form onSubmit={handleSaveFaq} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#15112B] mb-1">
              Customer Question
            </label>
            <input
              type="text"
              required
              value={faqQuestion}
              onChange={(e) => setFaqQuestion(e.target.value)}
              placeholder="e.g. What is your cancellation or refund policy?"
              className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#15112B] mb-1">
              Approved Answer
            </label>
            <textarea
              required
              rows={4}
              value={faqAnswer}
              onChange={(e) => setFaqAnswer(e.target.value)}
              placeholder="e.g. You can cancel your subscription or appointment within 24 hours for a full refund."
              className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-[#E3E4EA] bg-white text-[#15112B] focus:outline-none focus:border-[#15112B] focus:ring-1 focus:ring-[#15112B] font-medium"
            />
          </div>

          <div className="pt-2 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setIsFaqModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={faqSubmitting}
              className="px-5 py-2 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm cursor-pointer"
            >
              {faqSubmitting ? 'Saving...' : 'Save FAQ'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={!!pendingConfirm}
        onClose={() => !confirmBusy && setPendingConfirm(null)}
        title={pendingConfirm?.title || 'Confirm Action'}
      >
        <div className="space-y-4">
          <p className="text-xs text-[#5B586F] leading-relaxed">{pendingConfirm?.message}</p>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              disabled={confirmBusy}
              onClick={() => setPendingConfirm(null)}
              className="px-4 py-2 rounded-xl border border-[#E3E4EA] text-xs font-medium text-[#5B586F] hover:text-[#15112B] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={confirmBusy}
              onClick={async () => {
                if (!pendingConfirm) return;
                setConfirmBusy(true);
                try {
                  await pendingConfirm.action();
                } finally {
                  setConfirmBusy(false);
                  setPendingConfirm(null);
                }
              }}
              className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {confirmBusy ? 'Working...' : pendingConfirm?.confirmLabel || 'Confirm'}
            </button>
          </div>
        </div>
      </Modal>
    </Layout>
  );
};
