import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  MessageSquare,
  ArrowLeft,
  Bot,
  User,
  ThumbsUp,
  ThumbsDown,
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { apiGetCached, apiRequest, ConversationItem } from '../api/client';

export const ConversationsPage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const initialConvs = agentId ? apiGetCached<ConversationItem[]>(`/agents/${agentId}/conversations`) : null;
  const initialConvId = initialConvs?.[0]?.id || null;
  const initialConvDetails =
    agentId && initialConvId
      ? apiGetCached<ConversationItem>(`/agents/${agentId}/conversations/${initialConvId}`)
      : null;

  const [conversations, setConversations] = useState<ConversationItem[]>(() => initialConvs || []);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(() => initialConvId);
  const [selectedConv, setSelectedConv] = useState<ConversationItem | null>(() => initialConvDetails);
  const [isLoading, setIsLoading] = useState(() => !initialConvs);
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const fetchDetails = useCallback(async (convId: string) => {
    if (!agentId) return;
    const seq = ++requestSeqRef.current;
    setSelectedConvId(convId);
    const cachedDetail = apiGetCached<ConversationItem>(`/agents/${agentId}/conversations/${convId}`);
    if (cachedDetail) {
      setSelectedConv(cachedDetail);
      setIsLoadingDetails(false);
    } else {
      setIsLoadingDetails(true);
    }
    try {
      const details = await apiRequest<ConversationItem>(
        `/agents/${agentId}/conversations/${convId}`
      );
      if (seq === requestSeqRef.current) {
        setSelectedConv(details);
        setErrorMsg(null);
      }
    } catch (err: any) {
      if (seq === requestSeqRef.current) {
        console.error('Failed to load conversation details:', err);
        if (!cachedDetail) {
          setErrorMsg(err?.message || 'Unable to load conversation transcript.');
        }
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingDetails(false);
      }
    }
  }, [agentId]);

  useEffect(() => {
    let active = true;
    setErrorMsg(null);
    const cachedList = agentId ? apiGetCached<ConversationItem[]>(`/agents/${agentId}/conversations`) : null;
    if (cachedList) {
      setConversations(cachedList);
      setIsLoading(false);
      if (cachedList.length > 0) {
        setSelectedConvId(cachedList[0].id);
        const cd = apiGetCached<ConversationItem>(`/agents/${agentId}/conversations/${cachedList[0].id}`);
        if (cd) setSelectedConv(cd);
      }
    } else {
      setSelectedConv(null);
      setSelectedConvId(null);
      setIsLoading(true);
    }
    const fetchConversations = async () => {
      try {
        const data = await apiRequest<ConversationItem[]>(`/agents/${agentId}/conversations`);
        if (!active) return;
        setConversations(data);
        if (data.length > 0) {
          fetchDetails(data[0].id);
        }
      } catch (err: any) {
        console.error('Failed to load conversations:', err);
        if (active && !cachedList) setErrorMsg(err?.message || 'Unable to load conversations.');
      } finally {
        if (active) setIsLoading(false);
      }
    };
    if (agentId) {
      fetchConversations();
    }
    return () => {
      active = false;
    };
  }, [agentId, fetchDetails]);

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-4 font-sans flex flex-col h-[calc(100vh-7.5rem)] overflow-hidden">
        <div className="shrink-0">
          <Link
            to={`/dashboard/agents/${agentId}`}
            className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-1.5 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
          </Link>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-xl sm:text-2xl font-semibold font-heading text-[#15112B]">Conversations</h1>
              <p className="text-xs text-[#5B586F] font-normal">
                Review chat transcripts handled by this agent.
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E3E4EA] text-xs font-semibold text-[#15112B] shadow-2xs">
              <MessageSquare className="w-3.5 h-3.5 text-[#5B586F]" />
              {conversations.length} {conversations.length === 1 ? 'Session' : 'Sessions'} Logged
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="shrink-0 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-center justify-between font-medium">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-[11px] font-semibold underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[#5B586F] animate-pulse font-medium">
            Loading conversations...
          </div>
        ) : conversations.length === 0 ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="rounded-2xl border border-[#E3E4EA] bg-white p-10 text-center max-w-md shadow-sm">
              <div className="w-12 h-12 rounded-xl bg-[#F5F5F8] text-[#15112B] flex items-center justify-center mx-auto mb-3 border border-[#E3E4EA]">
                <MessageSquare className="w-6 h-6 text-[#15112B]" />
              </div>
              <h3 className="text-base font-semibold font-heading text-[#15112B]">No conversations recorded yet</h3>
              <p className="text-xs text-[#5B586F] mt-1 mb-6 font-normal">
                Conversations will stream here in real time when you test in Playground or visitors chat via the widget.
              </p>
              <Link
                to={`/dashboard/agents/${agentId}/test`}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#15112B] text-white text-xs font-medium hover:bg-[#2D2750] transition shadow-sm"
              >
                Open Test Playground
              </Link>
            </div>
          </div>
        ) : (
          <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-4 rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden min-h-0 shadow-sm">
            {/* Sidebar Conversation List */}
            <div className="border-r border-[#E3E4EA] flex flex-col h-full overflow-hidden bg-[#FAFAFC]">
              <div className="p-3 bg-white border-b border-[#E3E4EA] shrink-0">
                <div className="text-[10px] font-semibold text-[#15112B] uppercase tracking-wider font-heading">
                  Recent Sessions ({conversations.length})
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-[#E3E4EA]">
                {conversations.map((c) => (
                  <div
                    key={c.id}
                    onClick={() => fetchDetails(c.id)}
                    className={`p-3.5 cursor-pointer transition ${
                      selectedConvId === c.id
                        ? 'bg-white border-l-4 border-l-[#15112B] shadow-xs'
                        : 'hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="font-semibold text-xs text-[#15112B] truncate">
                        {c.title || 'Conversation Session'}
                      </span>
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA]">
                        {c.channel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#5B586F]">
                      <span>{c.message_count} messages</span>
                      <span>{new Date(c.updated_at).toLocaleDateString()}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Transcript Viewer */}
            <div className="md:col-span-2 flex flex-col h-full overflow-hidden bg-[#F5F5F8]">
              {isLoadingDetails && !selectedConv ? (
                <div className="flex items-center justify-center h-full text-xs text-[#5B586F] animate-pulse font-medium">
                  Loading transcript...
                </div>
              ) : selectedConv ? (
                <>
                  <div className="p-3.5 bg-white border-b border-[#E3E4EA] flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <div>
                      <h3 className="font-semibold text-xs text-[#15112B]">
                        Session: <span className="font-mono text-[#5B586F]">{selectedConv.session_id}</span>
                      </h3>
                      <span className="text-[11px] text-[#5B586F]">
                        Channel: {selectedConv.channel} &bull; Started:{' '}
                        {new Date(selectedConv.created_at).toLocaleString()}
                      </span>
                    </div>
                    {isLoadingDetails && (
                      <span className="text-[11px] text-[#5B586F] animate-pulse">Updating...</span>
                    )}
                  </div>

                  <div className="flex-1 p-5 overflow-y-auto space-y-4">
                    {selectedConv.messages?.map((m, idx) => (
                      <div
                        key={m.id || idx}
                        className={`flex gap-3 ${
                          m.role === 'user' ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        {m.role === 'assistant' && (
                          <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 shadow-xs ${
                            m.status === 'human'
                              ? 'bg-[#EEF2FF] text-[#3730A3] border-[#C7D2FE]'
                              : 'bg-white text-[#15112B] border-[#E3E4EA]'
                          }`}>
                            {m.status === 'human' ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4 text-[#15112B]" />}
                          </div>
                        )}
                        <div
                          className={`max-w-[80%] p-4 rounded-2xl text-xs leading-relaxed shadow-xs ${
                            m.role === 'user'
                              ? 'bg-[#15112B] text-white rounded-br-none'
                              : m.status === 'human'
                              ? 'bg-[#EEF2FF] text-[#15112B] border border-[#C7D2FE] rounded-bl-none'
                              : 'bg-white text-[#15112B] border border-[#E3E4EA] rounded-bl-none'
                          }`}
                        >
                          {m.role === 'assistant' && (m.status === 'human' || m.is_fallback || m.feedback) && (
                            <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                              {m.status === 'human' && (
                                <span className="text-[9px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-white text-[#3730A3] border border-[#C7D2FE]">
                                  Team Reply
                                </span>
                              )}
                              {m.is_fallback && (
                                <span className="text-[9px] font-semibold uppercase px-1.5 py-0.5 rounded-full bg-[#FFF6F3] text-[#E5532F] border border-[#F6CFC3]">
                                  Fallback
                                </span>
                              )}
                              {m.feedback === 1 && (
                                <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]">
                                  <ThumbsUp className="w-2.5 h-2.5" /> Helpful
                                </span>
                              )}
                              {m.feedback === -1 && (
                                <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200">
                                  <ThumbsDown className="w-2.5 h-2.5" /> Not helpful
                                </span>
                              )}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap">{m.content}</p>
                        </div>
                        {m.role === 'user' && (
                          <div className="w-8 h-8 rounded-full bg-[#15112B] text-white flex items-center justify-center shrink-0 font-medium text-xs shadow-xs">
                            <User className="w-4 h-4 text-white" />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-center h-full text-xs text-[#5B586F] font-medium">
                  Select a session on the left to inspect its transcript
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
};
