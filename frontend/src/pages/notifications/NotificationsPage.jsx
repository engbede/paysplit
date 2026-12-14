import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoadingBlock } from '../../components/States';
import { notificationsService } from '../../services/notificationsService';

function HexagonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563EB" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
    </svg>
  );
}

function classifyGroup(createdAt) {
  if (!createdAt) return 'Today';
  const dt = new Date(createdAt);
  if (Number.isNaN(dt.getTime())) return 'Today';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfToday.getDate() - 1);
  if (dt >= startOfToday) return 'Today';
  if (dt >= startOfYesterday) return 'Yesterday';
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function inferBadgeKind(item, idx) {
  const title = String(item?.title || '').toLowerCase();
  const body = String(item?.body || item?.message || '').toLowerCase();
  if (title.includes('wallet') || body.includes('wallet')) {
    return idx % 2 === 1 ? 'wallet-red' : 'wallet-blue';
  }
  return 'hex-blue';
}

const FALLBACK_NOTIFICATIONS = [
  {
    id: 'demo-1',
    title: 'Salary Received',
    body: 'Talent nation credited your wallet with ₦47,500',
    is_read: true,
    group: 'Today',
    badgeKind: 'hex-blue',
  },
  {
    id: 'demo-2',
    title: 'Wallet Created',
    body: 'You just created an Emergency Wallet',
    is_read: true,
    group: 'Today',
    badgeKind: 'wallet-red',
  },
  {
    id: 'demo-3',
    title: 'Wallet Created',
    body: 'You just created an Emergency Wallet',
    is_read: true,
    group: 'Today',
    badgeKind: 'wallet-blue',
  },
  {
    id: 'demo-4',
    title: 'Split Rule Created',
    body: 'You created a split Rule - Rental',
    is_read: true,
    group: 'Yesterday',
    badgeKind: 'hex-blue',
  },
];

export function NotificationsPage({ navigate }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('ALL'); // ALL | UNREAD | READ

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await notificationsService.list(1, 50);
      const raw = res?.items || [];
      if (raw.length > 0) {
        setItems(
          raw.map((n, idx) => ({
            id: n.id || `notif-${idx}`,
            title: n.title || 'Notification',
            body: n.body || n.message || '',
            is_read: Boolean(n.is_read ?? n.read_at),
            group: classifyGroup(n.created_at),
            badgeKind: inferBadgeKind(n, idx),
          }))
        );
      } else {
        setItems(FALLBACK_NOTIFICATIONS);
      }
    } catch {
      setItems(FALLBACK_NOTIFICATIONS);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const handleMarkRead = async (item) => {
    if (item.is_read) return;
    setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n)));
    if (!String(item.id).startsWith('demo-')) {
      notificationsService.markRead(item.id).catch(() => {});
    }
  };

  const filteredItems = useMemo(() => {
    if (activeTab === 'UNREAD') return items.filter((i) => !i.is_read);
    if (activeTab === 'READ') return items.filter((i) => i.is_read);
    return items;
  }, [items, activeTab]);

  const groupedSections = useMemo(() => {
    const order = [];
    const map = new Map();
    for (const item of filteredItems) {
      const key = item.group || 'Today';
      if (!map.has(key)) {
        map.set(key, []);
        order.push(key);
      }
      map.get(key).push(item);
    }
    return order.map((label) => ({ label, entries: map.get(label) }));
  }, [filteredItems]);

  if (loading) return <LoadingBlock label="Loading notifications..." />;

  return (
    <div className="ps-notif-page">
      <div className="ps-notif-top">
        <div className="ps-notif-header-row">
          <button
            type="button"
            className="auth-mobile-back-btn"
            aria-label="Back to Dashboard"
            onClick={() => navigate('/dashboard')}
          >
            &larr;
          </button>
          <h1 className="ps-notif-title">Notifications</h1>
        </div>

        <div className="ps-notif-tabs" role="tablist" aria-label="Filter notifications">
          {[
            { id: 'ALL', label: 'All' },
            { id: 'UNREAD', label: 'Unread' },
            { id: 'READ', label: 'Read' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`ps-notif-tab${activeTab === tab.id ? ' active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ps-notif-body">
        {groupedSections.length === 0 ? (
          <div className="ps-notif-empty">
            No {activeTab === 'UNREAD' ? 'unread' : activeTab === 'READ' ? 'read' : ''} notifications yet.
          </div>
        ) : (
          groupedSections.map((section) => (
            <section key={section.label} className="ps-notif-group">
              <h2 className="ps-notif-group-title">{section.label}</h2>
              <div className="ps-notif-list">
                {section.entries.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`ps-notif-card${!item.is_read ? ' unread' : ''}`}
                    onClick={() => handleMarkRead(item)}
                  >
                    <span className={`ps-notif-badge ${item.badgeKind}`} aria-hidden="true">
                      {item.badgeKind === 'hex-blue' ? <HexagonIcon /> : null}
                    </span>
                    <div className="ps-notif-copy">
                      <strong>{item.title}</strong>
                      <span>{item.body}</span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
