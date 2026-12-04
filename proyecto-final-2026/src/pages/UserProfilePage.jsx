import { useState, useEffect, useCallback, useRef } from 'react'
import { getSubforums } from '../services/subforumsService'
import { mapWithConcurrency } from '../services/apiClient'
import {
  getPostsBySubforum,
  updatePost,
  deletePost,
  likePost,
  dislikePost,
} from '../services/postsService'
import PostCard from '../components/posts/PostCard'
import PostFormModal from '../components/posts/PostFormModal'
import Modal from '../components/ui/Modal'
import ErrorAlert from '../components/ui/ErrorAlert'
import EmptyState from '../components/ui/EmptyState'
import {
  CommunityBannerArt,
  IconAward,
  IconCards,
  IconComment,
  IconEdit,
  IconFlame,
  IconImage,
  IconShare,
  IconSparkles,
  IconUpvote,
  SubforumEmblem,
  UserAvatar,
} from '../components/ui/ForumIcons'
import { formatDateTime, formatRelativeTime } from '../utils/formatDate'
import {
  computeAuthorRank,
  syncUpdatedPostInStorage,
} from '../utils/storage'

/**
 * Página de Perfil e Historial de Publicaciones de Usuario (#/u/:author).
 * Accesible con 1 clic sobre cualquier nombre de autor en posts, comentarios,
 * barra superior o panel derecho.
 */
export default function UserProfilePage({
  authorName,
  onBackHome,
  onSelectSubforum,
  onOpenPostDetail,
  onSelectAuthor,
  refreshTrigger,
  layout,
  onNotify,
}) {
  const [userPosts, setUserPosts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Filtros interactivos del historial del usuario
  const [selectedSubforum, setSelectedSubforum] = useState('all')
  const [sortBy, setSortBy] = useState('date') // 'date' | 'likes' | 'comments'
  const [mediaFilter, setMediaFilter] = useState('all') // 'all' | 'image' | 'text'

  // Edición y eliminación directa desde el historial del perfil
  const [editingPost, setEditingPost] = useState(null)
  const [deletingPost, setDeletingPost] = useState(null)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [visibleCount, setVisibleCount] = useState(4)
  const profileSentinelRef = useRef(null)

  const fetchUserHistory = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)

      // 1. Obtener todos los subforos del servidor
      const subRes = await getSubforums({
        page: 1,
        limit: 50,
        sortBy: 'lastActivity',
        order: 'desc',
      })
      const subList = subRes.data || []

      // 2. Consultar los posts de cada subforo y filtrar por el autor (case-insensitive)
      const allPostResponses = await mapWithConcurrency(subList, 6, (s) =>
        getPostsBySubforum(s.name, {
          page: 1,
          limit: 50,
          sortBy: 'date',
          order: 'desc',
        }).catch(() => ({ data: [] })),
      )

      const targetLower = (authorName || '').trim().toLowerCase()
      const matchedPosts = allPostResponses
        .flatMap((res) => res.data || [])
        .filter((p) => (p.author || '').trim().toLowerCase() === targetLower)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))

      setUserPosts(matchedPosts)
    } catch (err) {
      setError(err)
    } finally {
      setLoading(false)
    }
  }, [authorName])

  useEffect(() => {
    setSelectedSubforum('all')
    fetchUserHistory()
  }, [fetchUserHistory, refreshTrigger])

  const handleLike = async (post) => {
    try {
      const res = await likePost(post.subforum, post.id)
      setUserPosts((prev) =>
        prev.map((p) =>
          p.id === post.id && p.subforum === post.subforum
            ? { ...p, likes: res.likes, dislikes: res.dislikes }
            : p,
        ),
      )
    } catch (err) {
      setError(err)
    }
  }

  const handleDislike = async (post) => {
    try {
      const res = await dislikePost(post.subforum, post.id)
      setUserPosts((prev) =>
        prev.map((p) =>
          p.id === post.id && p.subforum === post.subforum
            ? { ...p, likes: res.likes, dislikes: res.dislikes }
            : p,
        ),
      )
    } catch (err) {
      setError(err)
    }
  }

  const handleEditPost = async (changes) => {
    if (!editingPost) return
    const updated = await updatePost(editingPost.subforum, editingPost.id, changes)
    syncUpdatedPostInStorage(updated)
    setUserPosts((prev) =>
      prev.map((p) =>
        p.id === updated.id && p.subforum === updated.subforum ? updated : p,
      ),
    )
    if (onNotify) onNotify(`Publicación #${updated.id} actualizada`)
  }

  const handleDeletePost = async () => {
    if (!deletingPost) return
    try {
      setDeleteLoading(true)
      await deletePost(deletingPost.subforum, deletingPost.id)
      setDeletingPost(null)
      await fetchUserHistory()
      if (onNotify) onNotify('Publicación eliminada del historial')
    } catch (err) {
      setError(err)
    } finally {
      setDeleteLoading(false)
    }
  }

  // Estadísticas y métricas calculadas del perfil del usuario
  const totalLikes = userPosts.reduce((acc, p) => acc + (p.likes || 0), 0)
  const totalDislikes = userPosts.reduce((acc, p) => acc + (p.dislikes || 0), 0)
  const netKarma = totalLikes - totalDislikes
  const totalCommentsReceived = userPosts.reduce(
    (acc, p) => acc + (p.commentCount || 0),
    0,
  )
  const totalVotes = totalLikes + totalDislikes
  const approvalRate =
    totalVotes > 0 ? Math.round((totalLikes / totalVotes) * 100) : 100
  const authorRank = computeAuthorRank({
    netKarma,
    postCount: userPosts.length,
  })

  // Subforos únicos donde ha publicado este usuario
  const activeCommunitiesMap = userPosts.reduce((acc, p) => {
    acc[p.subforum] = (acc[p.subforum] || 0) + 1
    return acc
  }, {})
  const activeCommunities = Object.entries(activeCommunitiesMap).sort(
    (a, b) => b[1] - a[1],
  )

  const latestPostDate = userPosts[0]?.createdAt || null
  const firstPostDate = userPosts[userPosts.length - 1]?.createdAt || null

  const filteredPosts = userPosts
    .filter((p) => {
      if (selectedSubforum !== 'all' && p.subforum !== selectedSubforum) {
        return false
      }
      if (mediaFilter === 'image' && !p.imageUrl) return false
      if (mediaFilter === 'text' && p.imageUrl) return false
      return true
    })
    .sort((a, b) => {
      if (sortBy === 'likes') return (b.likes || 0) - (a.likes || 0)
      if (sortBy === 'comments') {
        return (b.commentCount || 0) - (a.commentCount || 0)
      }
      return new Date(b.createdAt) - new Date(a.createdAt)
    })

  useEffect(() => {
    setVisibleCount(4)
  }, [authorName, selectedSubforum, mediaFilter, sortBy])

  useEffect(() => {
    const sentinel = profileSentinelRef.current
    if (!sentinel || filteredPosts.length <= visibleCount) return undefined
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleCount(filteredPosts.length)
      return undefined
    }
    let timerId = null
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          timerId = setTimeout(() => {
            setVisibleCount((prev) => Math.min(filteredPosts.length, prev + 4))
          }, 140)
        }
      },
      { rootMargin: '240px 0px', threshold: 0.01 },
    )
    observer.observe(sentinel)
    return () => {
      observer.disconnect()
      if (timerId) clearTimeout(timerId)
    }
  }, [filteredPosts.length, visibleCount])

  return (
    <div className="page-container">
      {/* Cabecera limpia de filtro por Autor (Basada en el campo `author` de la API sin cuentas) */}
      <header className="workspace-header-bar">
        <div className="workspace-title-block">
          <div className="author-filter-title-row">
            <h1 className="workspace-title">
              Publicaciones de: <span className="author-highlight">{authorName}</span>
            </h1>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onBackHome}
            >
              ← Quitar filtro de autor
            </button>
          </div>
          <span className="workspace-subtitle">
            {userPosts.length}{' '}
            {userPosts.length === 1 ? 'publicación' : 'publicaciones'} en{' '}
            {activeCommunities.length}{' '}
            {activeCommunities.length === 1 ? 'subforo' : 'subforos'} •{' '}
            {totalLikes} likes • {totalCommentsReceived} comentarios
            {latestPostDate
              ? ` • Última actividad ${formatRelativeTime(latestPostDate)}`
              : ''}
          </span>
        </div>

        <div className="workspace-controls-row">
          {activeCommunities.length > 1 && (
            <select
              className="select-input select-sm"
              value={selectedSubforum}
              onChange={(e) => setSelectedSubforum(e.target.value)}
              aria-label="Filtrar por subforo"
            >
              <option value="all">Todos los subforos ({userPosts.length})</option>
              {activeCommunities.map(([subName, count]) => (
                <option key={subName} value={subName}>
                  #{subName} ({count})
                </option>
              ))}
            </select>
          )}

          <select
            className="select-input select-sm"
            value={mediaFilter}
            onChange={(e) => setMediaFilter(e.target.value)}
            aria-label="Filtrar por multimedia"
          >
            <option value="all">Todo tipo</option>
            <option value="image">Con imagen</option>
            <option value="text">Solo texto</option>
          </select>

          <select
            className="select-input select-sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            aria-label="Ordenar publicaciones del autor"
          >
            <option value="date">Más recientes</option>
            <option value="likes">Más votadas</option>
            <option value="comments">Más comentadas</option>
          </select>
        </div>
      </header>

      <ErrorAlert error={error} onDismiss={() => setError(null)} />

      {/* Stream del Historial de Publicaciones del Usuario */}
      {loading ? (
        <div className="loading-stack">
          <div className="skeleton-card" />
          <div className="skeleton-card" />
        </div>
      ) : filteredPosts.length === 0 ? (
        <EmptyState
          icon="👤"
          title={`No hay publicaciones de ${authorName} con estos filtros`}
          description="Prueba seleccionando todos los subforos o vuelve al feed principal."
          actionLabel="Ver todas las publicaciones"
          onAction={() => {
            setSelectedSubforum('all')
            setMediaFilter('all')
          }}
        />
      ) : (
        <div className={`posts-feed feed-layout-${layout}`}>
          {filteredPosts.slice(0, visibleCount).map((post, idx) => (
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
                onOpenDetail={(postId) => onOpenPostDetail(post.subforum, postId)}
                onLike={() => handleLike(post)}
                onDislike={() => handleDislike(post)}
                onEdit={(p) => setEditingPost(p)}
                onDelete={(p) => setDeletingPost(p)}
              />
            </div>
          ))}

          {filteredPosts.length > visibleCount && (
            <div
              ref={profileSentinelRef}
              className="infinite-scroll-sentinel"
              aria-live="polite"
            >
              <span className="infinite-scroll-pulse" aria-hidden="true" />
              <span>Cargando más publicaciones al bajar...</span>
            </div>
          )}
        </div>
      )}

      {/* Modal para editar post desde el Perfil del Usuario */}
      <PostFormModal
        isOpen={Boolean(editingPost)}
        onClose={() => setEditingPost(null)}
        subforumName={editingPost?.subforum || ''}
        initialPost={editingPost}
        onSubmit={handleEditPost}
      />

      {/* Modal para eliminar post desde el Perfil del Usuario */}
      <Modal
        isOpen={Boolean(deletingPost)}
        onClose={() => setDeletingPost(null)}
        title="Confirmar eliminación de publicación"
        subtitle="Esta acción eliminará permanentemente el post y sus comentarios."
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
                onClick={handleDeletePost}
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
