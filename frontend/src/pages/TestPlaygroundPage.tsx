import React, { useEffect, useState, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  Send,
  RotateCcw,
  Bot,
  User,
  ArrowLeft,
  Sparkles,
  Clock,
  ExternalLink,
  ShieldCheck,
  Zap,
  ShoppingBag
} from 'lucide-react';
import { Layout } from '../components/Layout';
import { apiRequest, apiStreamRequest, Agent, ChatMessage, ProductCardItem } from '../api/client';

const sanitizeAndCloseMarkdown = (raw: string): string => {
  let text = raw || '';
  const boldTokens = text.match(/\*\*/g);
  if (boldTokens && boldTokens.length % 2 !== 0) {
    text += '**';
  }
  return text;
};

const renderInlineTokens = (line: string) => {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, pIdx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={pIdx} className="font-semibold text-[#15112B]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={pIdx} className="px-1 py-0.5 rounded bg-[#F5F5F8] text-[12px] font-mono text-[#15112B]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
};

const isMdTableRow = (line: string) => /^\|.+\|$/.test(line.trim());
const isMdTableSep = (line: string) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
const parseMdTableCells = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

const renderFormattedMessage = (content: string) => {
  const safeContent = sanitizeAndCloseMarkdown(content)
    .replace(/\r\n/g, '\n')
    .replace(/([:.!?])\s+[-•]\s+/g, '$1\n- ');
  const lines = safeContent.split('\n');
  const nodes: React.ReactNode[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed) {
      nodes.push(<span key={`sp-${idx}`} className="block h-2" />);
      continue;
    }

    if (isMdTableRow(trimmed) && idx + 1 < lines.length && isMdTableSep(lines[idx + 1])) {
      const headers = parseMdTableCells(trimmed);
      const rows: string[][] = [];
      let j = idx + 2;
      while (j < lines.length && isMdTableRow(lines[j])) {
        rows.push(parseMdTableCells(lines[j]));
        j++;
      }
      nodes.push(
        <div key={`tbl-${idx}`} className="my-2 overflow-x-auto rounded-lg border border-[#E3E4EA]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-[#F5F5F8]">
              <tr>
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-2.5 py-1.5 font-semibold text-[#15112B] border-b border-[#E3E4EA]">
                    {renderInlineTokens(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-[#E3E4EA] last:border-b-0">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-2.5 py-1.5 text-[#15112B]">
                      {renderInlineTokens(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      idx = j - 1;
      continue;
    }

    const isBullet = trimmed.startsWith('•') || trimmed.startsWith('- ') || trimmed.startsWith('* ');
    nodes.push(
      <span key={idx} className={isBullet ? 'block pl-2 my-0.5' : 'block'}>
        {renderInlineTokens(line)}
      </span>
    );
  }

  return nodes;
};

export const TestPlaygroundPage: React.FC = () => {
  const { agentId } = useParams<{ agentId: string }>();
  const [agent, setAgent] = useState<Agent | null>(() => {
    try {
      const s = sessionStorage.getItem(`ragentric_agent_${agentId}`);
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  });
  const [pendingSources, setPendingSources] = useState<any[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const s = sessionStorage.getItem(`ragentric_agent_${agentId}`);
      if (s) {
        const a = JSON.parse(s);
        return [{
          role: 'assistant',
          content: `Hello! I am ${a.name}. Ask me any question about our services, products, policies, or hours to verify how I answer from your company knowledge base!`,
        }];
      }
    } catch {}
    return [];
  });
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState<string>(() => `test_${Date.now()}`);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const fetchAgent = async () => {
      try {
        const data = await apiRequest<Agent>(`/agents/${agentId}`);
        setAgent(data);
        try {
          sessionStorage.setItem(`ragentric_agent_${agentId}`, JSON.stringify(data));
        } catch {}
        setMessages((prev) => {
          if (prev.length === 0) {
            return [{
              role: 'assistant',
              content: `Hello! I am ${data.name}. Ask me any question about our services, products, policies, or hours to verify how I answer from your company knowledge base!`,
            }];
          }
          return prev;
        });
      } catch (err) {
        console.error('Failed to load agent:', err);
      }
    };
    if (agentId) fetchAgent();
  }, [agentId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading, isStreaming]);

  const handleSendMessage = async (customText?: string) => {
    const query = customText || inputText;
    if (!query.trim() || isLoading || isStreaming) return;

    const userMsg: ChatMessage = { role: 'user', content: query.trim() };
    if (!customText) setInputText('');
    setIsLoading(true);
    setIsStreaming(true);

    // Append user message + empty assistant message ready for token streaming
    setMessages((prev) => [
      ...prev,
      userMsg,
      { role: 'assistant', content: '', sources: [] },
    ]);

    let incomingSources: any[] = [];
    let incomingProducts: ProductCardItem[] = [];

    streamAbortRef.current?.abort();
    const controller = new AbortController();
    streamAbortRef.current = controller;

    try {
      await apiStreamRequest(
        `/agents/${agentId}/test/stream`,
        { message: query.trim(), session_id: sessionId },
        {
          onSources: (sources) => {
            // Hold sources until response generation finishes
            incomingSources = sources || [];
          },
          onProducts: (products) => {
            incomingProducts = products || [];
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant') {
                updated[updated.length - 1] = {
                  ...last,
                  products: incomingProducts,
                };
              }
              return updated;
            });
          },
          onDelta: (text) => {
            // First token received — hide searching spinner immediately!
            setIsLoading(false);
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant') {
                updated[updated.length - 1] = {
                  ...last,
                  content: last.content + text,
                };
              }
              return updated;
            });
          },
          onReplace: (text) => {
            incomingProducts = [];
            setIsLoading(false);
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant') {
                updated[updated.length - 1] = {
                  ...last,
                  content: text,
                  products: [],
                };
              }
              return updated;
            });
          },
          onDone: (meta) => {
            setIsLoading(false);
            setIsStreaming(false);
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant') {
                updated[updated.length - 1] = {
                  ...last,
                  sources: incomingSources,
                  products: incomingProducts.length > 0 ? incomingProducts : last.products,
                  latency_ms: meta.latency_ms,
                };
              }
              return updated;
            });
          },
          onError: (err) => {
            setIsLoading(false);
            setIsStreaming(false);
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === 'assistant' && !last.content) {
                updated[updated.length - 1] = {
                  ...last,
                  content: err.message || 'I encountered an error retrieving answers from knowledge base. Please try again.',
                };
              }
              return updated;
            });
          },
        },
        controller.signal
      );
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setIsLoading(false);
      setIsStreaming(false);
      setMessages((prev) => {
        const updated = [...prev];
        const last = updated[updated.length - 1];
        if (last && last.role === 'assistant' && !last.content) {
          updated[updated.length - 1] = {
            ...last,
            content: err.message || 'I encountered an error retrieving answers from knowledge base. Please try again.',
          };
        }
        return updated;
      });
    } finally {
      setIsLoading(false);
      setIsStreaming(false);
    }
  };

  const handleReset = () => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setIsLoading(false);
    setIsStreaming(false);
    setSessionId(`test_${Date.now()}`);
    setMessages([
      {
        role: 'assistant',
        content: `Conversation restarted! How can I help you today?`,
      },
    ]);
  };

  const suggestedQuestions = [
    'What services or products do you offer?',
    'What are your business hours?',
    'Do you have a return or refund policy?',
    'How can I get in touch with human support?',
  ];

  return (
    <Layout>
      <div className="h-[calc(100vh-7.5rem)] flex flex-col font-sans max-w-5xl mx-auto overflow-hidden">
        {/* Top Header */}
        <div className="flex items-center justify-between pb-3 shrink-0">
          <div>
            <Link
              to={`/dashboard/agents/${agentId}`}
              className="text-xs font-semibold text-[#FF6B4A] hover:text-[#E05335] flex items-center gap-1.5 mb-1 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Agent Overview
            </Link>
            <div className="flex items-center gap-2">
              <h1 className="text-lg sm:text-xl font-heading font-semibold text-[#15112B]">
                Test Playground &bull; {agent?.name || 'Loading...'}
              </h1>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA] font-medium">
                Knowledge Grounding Active
              </span>
            </div>
          </div>

          <button
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E3E4EA] bg-white text-xs font-medium text-[#15112B] hover:bg-[#F5F5F8] transition cursor-pointer shadow-sm"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#5B586F]" />
            Reset Chat
          </button>
        </div>

        {/* Tip banner */}
        <div className="p-3 mb-3 rounded-xl bg-white border border-[#E3E4EA] flex items-center justify-between text-xs text-[#5B586F] shrink-0 shadow-sm">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 text-[#FF6B4A] shrink-0" />
            <span className="text-[11px] font-normal">
              <strong className="text-[#15112B]">Interactive Grounding Check:</strong> Test both known company questions and unknown questions to verify that your agent answers strictly from your approved documents.
            </span>
          </div>
        </div>

        {/* Main Chat Box */}
        <div className="flex-1 min-h-0 bg-white rounded-2xl border border-[#E3E4EA] flex flex-col overflow-hidden shadow-sm">
          {/* Messages Area */}
          <div className="flex-1 min-h-0 p-5 overflow-y-auto space-y-4 bg-[#F5F5F8]">
            {messages.map((msg, idx) => {
              if (msg.role === 'assistant' && !msg.content && isLoading) {
                return null;
              }
              const isStreamingThis = isStreaming && msg.role === 'assistant' && idx === messages.length - 1;
              return (
              <div
                key={idx}
                className={`flex gap-3 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role === 'assistant' && (
                  <div className="w-8 h-8 rounded-xl bg-white border border-[#E3E4EA] text-[#15112B] flex items-center justify-center shrink-0 shadow-sm">
                    <Bot className="w-4 h-4" />
                  </div>
                )}

                <div className="max-w-[80%] space-y-1.5">
                  <div
                    className={`p-4 rounded-2xl text-xs leading-relaxed font-normal shadow-sm ${
                      msg.role === 'user'
                        ? 'bg-[#15112B] text-white rounded-br-none'
                        : 'bg-white text-[#15112B] border border-[#E3E4EA] rounded-bl-none'
                    }`}
                  >
                    <div className="space-y-1">
                      {renderFormattedMessage(msg.content)}
                      {isStreamingThis && (
                        <span className="inline-block w-1.5 h-3 ml-0.5 bg-[#FF6B4A] animate-pulse align-middle" />
                      )}
                    </div>
                  </div>

                  {/* Interactive Product Carousel (Commerce / Catalog) */}
                  {msg.role === 'assistant' && msg.products && msg.products.length > 0 && (
                    <div className="flex gap-3 overflow-x-auto pb-2 pt-1">
                      {msg.products.map((prod) => (
                        <div
                          key={prod.id}
                          className="w-48 shrink-0 rounded-2xl border border-[#E3E4EA] bg-white overflow-hidden shadow-xs flex flex-col"
                        >
                          <div className="relative h-28 shrink-0 bg-[#F5F5F8] flex items-center justify-center overflow-hidden">
                            {prod.image_url ? (
                              <img
                                src={prod.image_url}
                                alt={prod.title}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <ShoppingBag className="w-7 h-7 text-[#8A879D]" />
                            )}
                            <span
                              className={`absolute top-2 left-2 text-[9px] font-bold px-2 py-0.5 rounded-full uppercase ${
                                prod.in_stock
                                  ? 'bg-[#EAF6EE] text-[#178A5B] border border-[#B8E3CA]'
                                  : 'bg-red-50 text-red-600 border border-red-200'
                              }`}
                            >
                              {prod.in_stock ? 'In Stock' : 'Out of Stock'}
                            </span>
                          </div>
                          <div className="p-3 flex flex-col gap-1.5 flex-1">
                            <div className="text-xs font-semibold text-[#15112B] line-clamp-2 min-h-[2rem]">
                              {prod.title}
                            </div>
                            <div className="flex items-baseline justify-between gap-2">
                              <div className="flex items-baseline gap-1.5">
                                <span className="text-xs font-bold text-[#15112B]">
                                  {prod.currency || '₹'}
                                  {Number(prod.price || 0).toLocaleString()}
                                </span>
                                {prod.compare_at_price && prod.compare_at_price > prod.price && (
                                  <span className="text-[10px] text-[#8A879D] line-through">
                                    {prod.currency || '₹'}
                                    {Number(prod.compare_at_price).toLocaleString()}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                                  prod.in_stock
                                    ? 'bg-[#15112B] text-white'
                                    : 'bg-[#F5F5F8] text-[#8A879D]'
                                }`}
                              >
                                {prod.in_stock ? 'ADD' : 'Sold Out'}
                              </span>
                            </div>
                            {prod.variants && prod.variants.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {prod.variants.slice(0, 4).map((v) => (
                                  <span
                                    key={v.id}
                                    className={`text-[9px] px-1.5 py-0.5 rounded border ${
                                      v.in_stock
                                        ? 'border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B]'
                                        : 'border-red-100 bg-red-50 text-red-400 line-through'
                                    }`}
                                  >
                                    {v.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Sources citation & Latency */}
                  {msg.role === 'assistant' && (
                    <div className="flex flex-col gap-1.5 px-1 font-medium">
                      <div className="flex items-center gap-3 text-[10px] text-[#5B586F]">
                        {msg.latency_ms !== undefined && (
                          <span className="flex items-center gap-1 font-mono text-[#178A5B]">
                            {msg.latency_ms === 0 ? (
                              <>
                                <Zap className="w-3 h-3 text-[#178A5B]" /> Instant Match
                              </>
                            ) : (
                              <>
                                <Clock className="w-3 h-3 text-[#5B586F]" /> {msg.latency_ms}ms
                              </>
                            )}
                          </span>
                        )}
                        {msg.sources && msg.sources.length > 0 && (
                          <span className="flex items-center gap-1 text-[#178A5B] font-semibold bg-[#EAF6EE] px-2 py-0.5 rounded-md border border-[#B8E3CA] text-[10px]">
                            <ShieldCheck className="w-3 h-3" /> Grounded in {msg.sources.length} document source(s)
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {msg.role === 'user' && (
                  <div className="w-8 h-8 rounded-full bg-[#15112B] text-white flex items-center justify-center shrink-0 font-bold text-xs shadow-sm">
                    <User className="w-4 h-4 text-white" />
                  </div>
                )}
              </div>
            );
          })}

            {isLoading && (
              <div className="flex gap-3 justify-start items-center text-xs text-[#15112B] font-medium italic">
                <div className="w-8 h-8 rounded-xl bg-white border border-[#E3E4EA] text-[#15112B] flex items-center justify-center shrink-0 shadow-sm animate-pulse">
                  <Bot className="w-4 h-4" />
                </div>
                <div className="p-3.5 rounded-2xl bg-white border border-[#E3E4EA] flex items-center gap-2 shadow-sm">
                  <span className="w-2 h-2 rounded-full bg-[#15112B] animate-ping" />
                  <span className="text-xs text-[#5B586F]">Searching company knowledge &amp; generating grounded response...</span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Quick-Prompt Suggestions */}
          <div className="p-3 border-t border-[#E3E4EA] bg-white flex items-center gap-2 overflow-x-auto shrink-0">
            <span className="text-[10px] font-semibold text-[#5B586F] shrink-0 uppercase tracking-wider">
              Quick test:
            </span>
            {suggestedQuestions.map((q) => (
              <button
                key={q}
                onClick={() => handleSendMessage(q)}
                disabled={isLoading}
                className="text-[11px] px-2.5 py-1 rounded-lg bg-[#F5F5F8] text-[#15112B] border border-[#E3E4EA] hover:border-[#15112B] transition whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
              >
                {q}
              </button>
            ))}
          </div>

          {/* Input Box Footer */}
          <div className="p-4 border-t border-[#E3E4EA] bg-white shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="flex items-center gap-3"
            >
              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder="Ask any question to test this agent..."
                disabled={isLoading}
                className="flex-1 px-4 py-3 rounded-xl border border-[#E3E4EA] bg-[#F5F5F8] text-[#15112B] placeholder:text-[#8A879D] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#15112B] focus:border-[#15112B] text-xs font-normal transition disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isLoading || !inputText.trim()}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#15112B] text-white text-xs font-semibold hover:bg-[#2D2750] transition shadow-sm disabled:opacity-40 cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                Send
              </button>
            </form>
          </div>
        </div>
      </div>
    </Layout>
  );
};
