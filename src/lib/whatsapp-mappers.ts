import { Conversation, WhatsappMessage } from '@/types/models'
import pb from '@/lib/pocketbase/client'

/**
 * Detecta valores inválidos pra nome de contato. Casos:
 *   - vazio/whitespace
 *   - só dígitos com comprimento ≥10 (provavelmente é o número, não nome
 *     real — bug histórico onde contact_name foi populado com o phone)
 *   - "Você", "Eu", "You", "Me" e variantes (bug do webhook antigo
 *     setando pushName como contact_name pra msgs fromMe)
 *
 * Centralizada aqui pra ser usada em mappers, CRM list e CRM detail —
 * sempre que um contact_name for exibido, passa por isso.
 */
import {
  formatPhoneBR,
  isInvalidContactName as checkInvalidName,
  resolveDisplayName,
} from '@/lib/phone'

export { isInvalidContactName } from '@/lib/phone'

/**
 * Resolve o nome de exibição final pra um contato/conversa: usa
 * contact_name se for um nome válido (não inválido pelo `isInvalidContactName`),
 * senão deriva do remote_jid formatado como telefone brasileiro.
 */
export function getDisplayName(
  contactName: string | undefined | null,
  remoteJid: string | undefined,
): string {
  return resolveDisplayName(contactName, remoteJid)
}

/**
 * Formata o JID ou número como display name consistente.
 * Nunca exibe o JID cru ou número sem formato brasileiro: ex: (35) 99288-0270.
 */
export function jidToDisplayName(jid?: string): string {
  return resolveDisplayName(null, jid)
}

export function conversationsToChats(conversations: Conversation[]) {
  if (!Array.isArray(conversations)) return []
  const chats: ReturnType<typeof mapConversationToChat>[] = []
  // Um único registro corrompido do backend NUNCA derruba a lista inteira
  // (nem deixa a exceção escapar para o ErrorBoundary global da rota):
  // o registro problemático é pulado e o resto da lista renderiza.
  for (const c of conversations) {
    if (!c) continue
    try {
      chats.push(mapConversationToChat(c))
    } catch (err) {
      console.warn('[whatsapp-mappers] conversa ignorada por dado inválido:', err)
    }
  }
  return chats
}

function mapConversationToChat(c: Conversation) {
  let lastMsgText = c.last_message || ''
  if (lastMsgText === '[image]') lastMsgText = 'Foto'
  else if (lastMsgText === '[video]') lastMsgText = 'Vídeo'
  else if (lastMsgText === '[audio]') lastMsgText = 'Áudio'
  else if (lastMsgText === '[document]') lastMsgText = 'Documento'
  else if (lastMsgText === '[sticker]') lastMsgText = 'Figurinha'
  else if (lastMsgText === '[Enquete]') lastMsgText = '📊 Enquete'
  else if (lastMsgText === '[Localização compartilhada]')
    lastMsgText = '📍 Localização compartilhada'
  else if (lastMsgText === '[Contato compartilhado]') lastMsgText = '👤 Contato compartilhado'
  else if (lastMsgText === '[Contatos compartilhados]') lastMsgText = '👥 Contatos compartilhados'
  else if (lastMsgText === '[Reação]') lastMsgText = '👍 Reação'
  else if (lastMsgText === '[Mensagem temporária]') lastMsgText = '💬 Mensagem temporária'
  else if (lastMsgText === '[Mensagem do sistema]') lastMsgText = '🔒 Mensagem do sistema'
  else if (lastMsgText === '[Mensagem de template]') lastMsgText = '📝 Template'
  else if (lastMsgText === '[Mensagem vinculada]') lastMsgText = '🔗 Mensagem vinculada'
  else if (lastMsgText === '[Álbum de mídia]' || lastMsgText === '[album]') lastMsgText = '📸 Álbum'
  else if (lastMsgText === '[Mensagem fixada]' || lastMsgText === '[pinInChat]')
    lastMsgText = '📌 Fixada'
  else if (lastMsgText === '[Mensagem criptografada]' || lastMsgText === '[secretEncryptedMessage]')
    lastMsgText = '🔒 Criptografada'
  else if (lastMsgText === '[mensagem não suportada]' || lastMsgText === '[Mensagem não suportada]')
    lastMsgText = '📎 Mensagem não suportada'

  // Preferir o timestamp REAL da última mensagem (em segundos, vindo do
  // Baileys). Se não tiver, deixa undefined — o ChatList já trata vazio
  // corretamente (não exibe horário). Antes caía pra `updated` (upload
  // time), o que mascarava convs sem timestamp real e bagunçava a ordem.
  // Guard: timestamp não-numérico/lixo (ex.: string do JSVM) viraria NaN e
  // toISOString() lança RangeError — exatamente o crash que jogava a
  // /conversas no ErrorBoundary global. Inválido → undefined (sem horário).
  const rawTs = Number(c.last_message_timestamp)
  const tsMs = Number.isFinite(rawTs) && rawTs > 0 ? rawTs * 1000 : NaN
  const realTs =
    !isNaN(tsMs) && !isNaN(new Date(tsMs).getTime()) ? new Date(tsMs).toISOString() : undefined

  return {
    id: c.id,
    type: c.type || 'individual',
    // Pula contact_phone como fallback: ele às vezes guarda só o número
    // cru sem formatação (ex.: "208439242412160" aparecia na lista).
    // Usa getDisplayName que também invalida contact_name "lixo" (só
    // dígitos longos, ou "Você"/"Eu") antes de cair pro JID formatado.
    name: getDisplayName(c.contact_name, c.remote_jid),
    phone: c.contact_phone || '',
    unread: c.unread_count || 0,
    avatar: c.avatar_url || '',
    instance_name: c.instance_name,
    remote_jid: c.remote_jid,
    archived: c.archived === true,
    messages: [],
    ai_agent_id: c.ai_agent_id || null,
    ai_enabled: !!c.ai_enabled,
    category_ids: c.category_ids || [],
    ...(c.is_group ? { groupDetails: { participants: c.group_size || 0, colors: {} } } : {}),
    ...(c.last_message
      ? {
          lastMessage: {
            text: lastMsgText,
            timestamp: realTs,
          },
        }
      : {}),
  }
}

export function whatsappMessagesToMessages(messages: WhatsappMessage[]) {
  if (!Array.isArray(messages)) return []
  // Um único registro corrompido do backend NUNCA derruba a área de mensagens
  // inteira (nem deixa a exceção escapar ao ErrorBoundary global da
  // /conversas): a mensagem problemática é pulada com warn e o resto renderiza.
  // Mesmo padrão de conversationsToChats acima.
  const mapped: ReturnType<typeof mapWhatsappMessage>[] = []
  for (const m of messages) {
    if (!m) continue
    try {
      mapped.push(mapWhatsappMessage(m))
    } catch (err) {
      console.warn('[whatsapp-mappers] mensagem ignorada por dado inválido:', err)
    }
  }
  return mapped
}

interface MappedMessageContext {
  typeStr: string
  timestampSec: number
  createdMs: number
}

function mapWhatsappMessage(m: WhatsappMessage) {
  // Campos acessados com guard: um registro do backend pode vir com campos
  // ausentes ou de tipo inesperado (string onde era número etc.) — nenhum
  // acesso deve lançar aqui dentro; o que lançar é pulado pelo try/catch
  // de whatsappMessagesToMessages.
  const typeStr = typeof m.message_type === 'string' ? m.message_type : String(m.message_type ?? '')
  const timestampSec = Number(m.timestamp)
  const createdMs = m.created ? new Date(m.created as string | number).getTime() : NaN
  return buildMappedMessage(m, { typeStr, timestampSec, createdMs })
}

function buildMappedMessage(m: WhatsappMessage, ctx: MappedMessageContext) {
  const typeStr = ctx.typeStr
  const isMedia = [
    'imageMessage',
    'videoMessage',
    'audioMessage',
    'documentMessage',
    'stickerMessage',
    'image',
    'video',
    'audio',
    'document',
    'sticker',
  ].includes(typeStr)

  const mediaType = typeStr.endsWith('Message') ? typeStr.replace('Message', '') : typeStr

  const mediaUrl =
    m.media_url ||
    (m.media_file ? `${pb.baseUrl}/api/files/whatsapp_messages/${m.id}/${m.media_file}` : '')

  let linkPreview = undefined
  if (m.link_url) {
    linkPreview = {
      url: m.link_url,
      title: m.link_title || '',
      description: m.link_description || '',
      thumbnailB64: m.link_thumbnail_b64 || '',
    }
  }

  let parsedReactions = []
  if (m.reactions) {
    try {
      parsedReactions = typeof m.reactions === 'string' ? JSON.parse(m.reactions) : m.reactions
    } catch {
      /* intentionally ignored */
    }
  }

  return {
    id: m.id,
    messageType: typeStr,
    senderId: m.from_me ? 'me' : m.participant_jid || m.remote_jid,
    pushName: m.participant_pushname || m.push_name,
    text: m.content || '',
    status: m.status,
    // Guard de timestamp inválido (0/nulo/lixo): nunca inventar data nem
    // deixar Invalid Date escapar (format() lança RangeError e derruba a
    // renderização em /conversas). Inválido → '' e a UI exibe '—' / vazio.
    timestamp: (() => {
      const d =
        Number.isFinite(ctx.timestampSec) && ctx.timestampSec > 0
          ? new Date(ctx.timestampSec * 1000)
          : !isNaN(ctx.createdMs)
            ? new Date(ctx.createdMs)
            : null
      return d && !isNaN(d.getTime()) ? d.toISOString() : ''
    })(),
    isRead: m.status === 'read' || m.status === 'played',
    isForwarded: m.is_forwarded === true,
    linkPreview,
    reactions: parsedReactions,
    ...(isMedia && mediaType && mediaUrl
      ? {
          media: {
            type: mediaType as any,
            url: mediaUrl,
            name: m.media_filename || m.media_file || '',
            mimetype: m.media_mimetype || '',
          },
        }
      : {}),
    // Transcrição de áudio (gerada pelo cron transcribe_audio_queue / endpoint
    // transcribe-audio). Vazia = campo ausente, nada aparece no chat (null-safe).
    transcription: (m.transcription || '').trim(),
  }
}
