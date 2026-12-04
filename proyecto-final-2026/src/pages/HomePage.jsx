import { useState, useEffect, useCallback, useRef } from 'react'
import { getSubforums } from '../services/subforumsService'
import { mapWithConcurrency } from '../services/apiClient'
import {
  getPostsBySubforum,
  createPost,
  updatePost,
  deletePost,
  likePost,
  dislikePost,
} from '../services/postsService'
import SubforumCard from '../components/subforums/SubforumCard'
import PostCard, {
  FLAIR_FILTER_OPTIONS,
  postMatchesFlairFilter,
  renderFlairIcon,
} from '../components/posts/PostCard'
import PostFormModal from '../components/posts/PostFormModal'
import QuickPostComposer from '../components/posts/QuickPostComposer'
import Pagination from '../components/ui/Pagination'
import Modal from '../components/ui/Modal'
import ErrorAlert from '../components/ui/ErrorAlert'
import EmptyState from '../components/ui/EmptyState'
import {
  getSubforumDotColor,
  IconCards,
  IconList,
  IconPlus,
  IconRefresh,
} from '../components/ui/ForumIcons'
import { getSavedBookmarks, syncUpdatedPostInStorage } from '../utils/storage'

export default function HomePage({
  activeTab = 'for-you',
  onChangeTab,
  searchQuery = '',
  onSelectSubforum,
  onOpenPostDetail,
  onSelectAuthor,
  onOpenCreateSubforum,
  refreshTrigger,
  layout,
  onLayoutChange,
  onSubforumsLoaded,
  onRecentPostsLoaded,
  onNotify,
}) {
  const [subforums, setSubforums] = useState([])
  const [recentPosts, setRecentPosts] = useState([])
  const [bookmarks, setBookmarks] = useState(getSavedBookmarks)
  const [pagination, setPagination] = useState(null)
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(10)
  const [sortBy, setSortBy] = useState('lastActivity')
  const [order, setOrder] = useState('desc')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const [editingPost, setEditingPost] = useState(null)
  const [deletingPost, setDeletingPost] = useState(null)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [visiblePostsCount, setVisiblePostsCount] = useState(5)
  const [isSyncing, setIsSyncing] = useState(false)
  const [flairFilter, setFlairFilter] = useState('all')
  const loadMoreRef = useRef(null)

  const fetchHomeData = useCallback(
    async (silent = false) => {
      try {
        if (!silent) {
          setLoading(true)
        } else {
          setIsSyncing(true)
        }
        setError(null)
        const [dirResponse, allSubResponse] = await Promise.all([
          getSubforums({ page, limit, sortBy, order }),
          getSubforums({
            page: 1,
            limit: 50,
            sortBy: 'lastActivity',
            order: 'desc',
          }).catch(() => null),
        ])
        const list = dirResponse.data || []
        const allSubs = allSubResponse?.data?.length ? allSubResponse.data : list
        setSubforums(allSubs)
        setPagination(dirResponse.pagination || null)
        if (onSubforumsLoaded) onSubforumsLoaded(allSubs)

        if (allSubs.length > 0) {
          const postLists = await mapWithConcurrency(allSubs, 6, (s) =>
            getPostsBySubforum(s.name, {
              page: 1,
              limit: 50,
              sortBy: 'date',
              order: 'desc',
            }).catch(() => ({ data: [] })),
          )
          const merged = postLists
            .flatMap((r) => r.data || [])
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          setRecentPosts(merged)
          if (onRecentPostsLoaded) onRecentPostsLoaded(merged)
        } else {
          setRecentPosts([])
          if (onRecentPostsLoaded) onRecentPostsLoaded([])
        }
      } catch (err) {
        if (!silent) setError(err)
      } finally {
        setLoading(false)
        setIsSyncing(false)
      }
    },
    [page, limit, sortBy, order, onSubforumsLoaded, onRecentPostsLoaded],
  )

  useEffect(() => {
    fetchHomeData(false)
  }, [fetchHomeData, refreshTrigger])

  // Auto-sincronización silenciosa cada 25s para sesiones con múltiples usuarios conectados
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchHomeData(true)
      }
    }, 25000)
    return () => clearInterval(interval)
  }, [fetchHomeData])

  useEffect(() => {
    const onBookmarksUpdate = () => setBookmarks(getSavedBookmarks())
    window.addEventListener('lcc-bookmarks-changed', onBookmarksUpdate)
    return () => window.removeEventListener('lcc-bookmarks-changed', onBookmarksUpdate)
  }, [])

  const handleQuickPublishFromHome = async (targetSubforum, payload) => {
    await createPost(targetSubforum, payload)
    await fetchHomeData()
    if (onNotify) onNotify(`Publicado en r/${targetSubforum}`)
  }

  const handleLikeFromHome = async (post) => {
    try {
      const res = await likePost(post.subforum, post.id)
      setRecentPosts((prev) => {
        const next = prev.map((p) =>
          p.id === post.id && p.subforum === post.subforum
            ? { ...p, likes: res.likes, dislikes: res.dislikes }
            : p,
        )
        if (onRecentPostsLoaded) onRecentPostsLoaded(next)
        return next
      })
    } catch (err) {
      setError(err)
    }
  }

  const handleDislikeFromHome = async (post) => {
    try {
      const res = await dislikePost(post.subforum, post.id)
      setRecentPosts((prev) => {
        const next = prev.map((p) =>
          p.id === post.id && p.subforum === post.subforum
            ? { ...p, likes: res.likes, dislikes: res.dislikes }
            : p,
        )
        if (onRecentPostsLoaded) onRecentPostsLoaded(next)
        return next
      })
    } catch (err) {
      setError(err)
    }
  }

  const handleEditPostFromHome = async (changes) => {
    if (!editingPost) return
    const updated = await updatePost(editingPost.subforum, editingPost.id, changes)
    syncUpdatedPostInStorage(updated)
    setRecentPosts((prev) => {
      const next = prev.map((p) =>
        p.id === updated.id && p.subforum === updated.subforum ? updated : p,
      )
      if (onRecentPostsLoaded) onRecentPostsLoaded(next)
      return next
    })
    if (onNotify) onNotify(`Post #${updated.id} actualizado`)
  }

  const handleDeletePostFromHome = async () => {
    if (!deletingPost) return
    try {
      setDeleteLoading(true)
      await deletePost(deletingPost.subforum, deletingPost.id)
      setDeletingPost(null)
      await fetchHomeData()
      if (onNotify) onNotify('Publicación eliminada')
    } catch (err) {
      setError(err)
    } finally {
      setDeleteLoading(false)
    }
  }

  const q = searchQuery.trim().replace(/^[#@]/, '').toLowerCase()

  const sourcePosts = activeTab === 'saved' ? bookmarks : recentPosts

  const displayedPosts = [...sourcePosts]
    .filter((p) => postMatchesFlairFilter(p, flairFilter))
    .filter((p) => {
      if (!q) return true
      return (
        p.title.toLowerCase().includes(q) ||
        p.content.toLowerCase().includes(q) ||
        p.author.toLowerCase().includes(q) ||
        p.subforum.toLowerCase().includes(q)
      )
    })
    .sort((a, b) => {
      if (activeTab === 'popular') {
        return b.likes - a.likes
      }
      return new Date(b.createdAt) - new Date(a.createdAt)
    })

  // Reiniciar conteo visible al cambiar de pestaña, filtro o búsqueda
  useEffect(() => {
    setVisiblePostsCount(5)
  }, [activeTab, flairFilter, q])

  // Infinite Scroll automático al bajar por el feed
  useEffect(() => {
    const sentinel = loadMoreRef.current
    if (!sentinel || displayedPosts.length <= visiblePostsCount) return undefined
    if (typeof IntersectionObserver === 'undefined') {
      setVisiblePostsCount(displayedPosts.length)
      return undefined
    }
    let timerId = null
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          timerId = setTimeout(() => {
            setVisiblePostsCount((prev) =>
              Math.min(displayedPosts.length, prev + 4),
            )
          }, 140)
        }
      },
      { rootMargin: '260px 0px', threshold: 0.01 },
    )
    observer.observe(sentinel)
    return () => {
      observer.disconnect()
      if (timerId) clearTimeout(timerId)
    }
  }, [displayedPosts.length, visiblePostsCount])

  const filteredSubforums = q
    ? subforums.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q),
      )
    : subforums

  const sectionTitle =
    activeTab === 'popular'
      ? 'Publicaciones más votadas'
      : activeTab === 'saved'
        ? 'Publicaciones guardadas'
        : activeTab === 'explore'
          ? 'Directorio de subforos'
          : 'Publicaciones recientes'

  return (
    <div className="page-container">
      {/* Cabecera uniforme del área de trabajo */}
      <header className="workspace-header-bar">
        <div className="workspace-title-block">
          <h1 className="workspace-title">{sectionTitle}</h1>
          <span className="workspace-subtitle">
            {pagination?.total ?? subforums.length} subforos •{' '}
            {recentPosts.length} publicaciones activas
          </span>
        </div>

        <div className="workspace-controls-row">
          <div className="reddit-feed-tabs" role="tablist">
            <button
              type="button"
              className={`reddit-feed-tab ${activeTab === 'for-you' ? 'active' : ''}`}
              onClick={() => onChangeTab && onChangeTab('for-you')}
            >
              <span>Recientes</span>
            </button>
            <button
              type="button"
              className={`reddit-feed-tab ${activeTab === 'popular' ? 'active' : ''}`}
              onClick={() => onChangeTab && onChangeTab('popular')}
            >
              <span>Más votadas</span>
            </button>
            <button
              type="button"
              className={`reddit-feed-tab ${activeTab === 'saved' ? 'active' : ''}`}
              onClick={() => onChangeTab && onChangeTab('saved')}
            >
              <span>
                Guardadas{bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}
              </span>
            </button>
            <button
              type="button"
              className={`reddit-feed-tab ${activeTab === 'explore' ? 'active' : ''}`}
              onClick={() => onChangeTab && onChangeTab('explore')}
            >
              <span>Subforos</span>
            </button>
          </div>

          <div className="reddit-view-selector">
            <button
              type="button"
              className="reddit-view-btn"
              onClick={() => {
                fetchHomeData(true)
                if (onNotify) onNotify('Publicaciones sincronizadas')
              }}
              disabled={isSyncing || loading}
              title="Sincronizar con el servidor"
            >
              <IconRefresh
                size={14}
                className={isSyncing ? 'icon-spin-active' : ''}
              />
            </button>
            <button
              type="button"
              className={`reddit-view-btn ${layout !== 'compact' ? 'active' : ''}`}
              onClick={() => onLayoutChange && onLayoutChange('reddit')}
              title="Vista detallada"
            >
              <IconCards size={14} />
            </button>
            <button
              type="button"
              className={`reddit-view-btn ${layout === 'compact' ? 'active' : ''}`}
              onClick={() => onLayoutChange && onLayoutChange('compact')}
              title="Vista compacta"
            >
              <IconList size={14} />
            </button>
          </div>
        </div>
      </header>

      {/* Cinta rápida móvil de subforos */}
      {subforums.length > 0 && activeTab !== 'explore' && (
        <div
          className="top-communities-dock"
          aria-label="Acceso rápido a subforos"
        >
          {subforums.map((sub) => (
            <button
              key={sub.name}
              type="button"
              className="dock-community-chip"
              onClick={() => onSelectSubforum(sub.name)}
            >
              <span
                className="notion-sticker-dot"
                style={{ backgroundColor: getSubforumDotColor(sub.name) }}
                aria-hidden="true"
              />
              <span>{sub.name}</span>
              <small>{sub.postCount}</small>
            </button>
          ))}
          <button
            type="button"
            className="dock-community-chip dock-chip-add"
            onClick={onOpenCreateSubforum}
          >
            <IconPlus size={13} />
            <span>Crear subforo</span>
          </button>
        </div>
      )}

      {/* Compositor Rápido discreto de 1 línea */}
      {subforums.length > 0 && activeTab !== 'explore' && (
        <QuickPostComposer
          subforums={subforums}
          onPublish={handleQuickPublishFromHome}
        />
      )}

      {/* Filtros rápidos de categoría en el feed */}
      {activeTab !== 'explore' && (
        <div className="home-flair-bar" role="group" aria-label="Filtrar publicaciones por tema">
          <div className="filter-chips">
            {FLAIR_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`filter-chip ${flairFilter === opt.id ? 'active' : ''}`}
                onClick={() => setFlairFilter(opt.id)}
              >
                {opt.id !== 'all' && renderFlairIcon(opt.id, 13)}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
          {flairFilter !== 'all' && (
            <span className="home-flair-count">
              {displayedPosts.length}{' '}
              {displayedPosts.length === 1 ? 'resultado' : 'resultados'}
            </span>
          )}
        </div>
      )}

      <ErrorAlert error={error} onDismiss={() => setError(null)} />

      {/* VISTA 1, 2 y 3: FEED DE POSTS ("Para Ti", "Más Votados" y "Guardados") */}
      {(activeTab === 'for-you' || activeTab === 'popular' || activeTab === 'saved') && (
        <>
          {loading ? (
            <div className="loading-stack">
              <div className="skeleton-card" />
              <div className="skeleton-card" />
            </div>
          ) : displayedPosts.length === 0 ? (
            <EmptyState
              icon={activeTab === 'saved' ? '🔖' : '📭'}
              title={
                activeTab === 'saved'
                  ? 'Aún no tienes publicaciones guardadas'
                  : 'No hay publicaciones para mostrar'
              }
              description={
                activeTab === 'saved'
                  ? 'Haz clic en "Guardar" en cualquier publicación para consultarla aquí.'
                  : 'Sé la primera persona en publicar usando la barra superior.'
              }
              actionLabel={
                activeTab === 'saved' ? 'Ir al Feed Principal' : 'Explorar subforos'
              }
              onAction={() =>
                onChangeTab &&
                onChangeTab(activeTab === 'saved' ? 'for-you' : 'explore')
              }
            />
          ) : (
            <div className={`posts-feed feed-layout-${layout}`}>
              {displayedPosts.slice(0, visiblePostsCount).map((post, idx) => (
                <div
                  key={`${post.subforum}-${post.id}`}
                  className={`animate-stagger feed-item-wrapper ${
                    idx === 0 || Boolean(post.imageUrl) ? 'bento-span-featured' : ''
                  }`}
                  style={{ '--stagger': idx }}
                >
                  <PostCard
                    post={post}
                    layout={layout}
                    onSelectSubforum={onSelectSubforum}
                    onSelectAuthor={onSelectAuthor}
                    onOpenDetail={(postId) =>
                      onOpenPostDetail(post.subforum, postId)
                    }
                    onLike={() => handleLikeFromHome(post)}
                    onDislike={() => handleDislikeFromHome(post)}
                    onEdit={(p) => setEditingPost(p)}
                    onDelete={(p) => setDeletingPost(p)}
                  />
                </div>
              ))}

              {displayedPosts.length > visiblePostsCount ? (
                <div
                  ref={loadMoreRef}
                  className="infinite-scroll-sentinel"
                  aria-live="polite"
                >
                  <span className="infinite-scroll-pulse" aria-hidden="true" />
                  <span>Cargando más publicaciones al bajar...</span>
                </div>
              ) : (
                displayedPosts.length > 4 && (
                  <div className="infinite-scroll-end">
                    <span>Has llegado al final de las publicaciones</span>
                  </div>
                )
              )}
            </div>
          )}
        </>
      )}

      {/* VISTA 3: DIRECTORIO DE COMUNIDADES / SUBFOROS (GET /subforums) */}
      {activeTab === 'explore' && (
        <section className="home-section">
          <div className="filters-panel">
            <div className="filters-row-top">
              <strong style={{ fontSize: '0.92rem' }}>
                Directorio de Subforos ({pagination?.total ?? subforums.length})
              </strong>

              <div className="toolbar-controls">
                <label htmlFor="subforum-sort" className="filter-inline-label">
                  Ordenar por:
                </label>
                <select
                  id="subforum-sort"
                  className="select-input select-sm"
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(e.target.value)
                    setPage(1)
                  }}
                >
                  <option value="lastActivity">Última actividad</option>
                  <option value="postCount">Cantidad de posts</option>
                </select>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))
                    setPage(1)
                  }}
                >
                  {order === 'desc' ? '↓ Descendente' : '↑ Ascendente'}
                </button>

                <select
                  className="select-input select-sm"
                  value={limit}
                  onChange={(e) => {
                    setLimit(Number(e.target.value))
                    setPage(1)
                  }}
                  aria-label="Subforos por página"
                >
                  <option value={5}>5 por pág.</option>
                  <option value={10}>10 por pág.</option>
                  <option value={20}>20 por pág.</option>
                  <option value={50}>50 por pág.</option>
                </select>
              </div>
            </div>
          </div>

          {loading ? (
            <div className="loading-grid">
              <div className="skeleton-card" />
              <div className="skeleton-card" />
            </div>
          ) : filteredSubforums.length === 0 ? (
            <EmptyState
              icon="🌐"
              title="No se encontraron subforos"
              description="Crea un nuevo subforo para iniciar una comunidad."
              actionLabel="+ Crear Subforo"
              onAction={onOpenCreateSubforum}
            />
          ) : (
            <>
              <div className="subforums-grid">
                {filteredSubforums.map((sub, idx) => (
                  <div
                    key={sub.name}
                    className="animate-stagger"
                    style={{ '--stagger': idx }}
                  >
                    <SubforumCard
                      subforum={sub}
                      onSelect={onSelectSubforum}
                      layout={layout}
                    />
                  </div>
                ))}
              </div>

              <Pagination
                pagination={pagination}
                onPageChange={(newPage) => setPage(newPage)}
              />
            </>
          )}
        </section>
      )}

      {/* Modal para editar post desde el Feed Global (PATCH) */}
      <PostFormModal
        isOpen={Boolean(editingPost)}
        onClose={() => setEditingPost(null)}
        subforumName={editingPost?.subforum || ''}
        initialPost={editingPost}
        onSubmit={handleEditPostFromHome}
      />

      {/* Modal para eliminar post desde el Feed Global (DELETE -> 204 No Content) */}
      <Modal
        isOpen={Boolean(deletingPost)}
        onClose={() => setDeletingPost(null)}
        title="Confirmar eliminación de publicación"
        subtitle="Esta acción es permanente y eliminará el post junto con todos sus comentarios."
        size="sm"
      >
        {deletingPost && (
          <div className="form-stack">
            <div className="confirm-post-box">
              <strong>{deletingPost.title}</strong>
              <span>
                #{deletingPost.subforum} • por {deletingPost.author}
              </span>
            </div>
            <div className="modal-footer-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setDeletingPost(null)}
                disabled={deleteLoading}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleDeletePostFromHome}
                disabled={deleteLoading}
              >
                {deleteLoading ? 'Eliminando...' : 'Sí, eliminar post'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
