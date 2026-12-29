# Edit and resend

Correct a sent prompt or retry a failed turn without adding a second copy of the prompt to the conversation. Select the pencil below your message, review the attachments, and choose where to continue.

**Current chat** removes the selected message and all later messages before sending your edit. File changes remain. If you need the later replies, choose **New chat**. It keeps the original chat and starts another in the same workspace with a summary of earlier messages. Long histories may be shortened.

## Requirements and options

Both the Paseo app and host require **0.23.0 or later**. Use your existing agent. No extra account or API key is needed.

To replace a message, let the running task finish or stop it, then handle pending approvals and queued messages. Paseo can reopen a saved chat. If your agent can’t rewind the chat without reverting files, choose **New chat**.

On desktop and web, edit in the composer, inline, or in a separate panel. On a phone, use **Edit message** above the composer to open the panel. The interface follows Paseo’s language setting and supports English and Simplified Chinese.

The plugin reuses available images, file references, and attached text. It can’t recover attachments missing from the chat record. For full image previews, make ImageMagick 7 (`magick`) available on the host. Without it, previews are limited to PNG, JPEG, WebP, and GIF files up to 1 MiB.

## Permissions and data

You need workspace write access or host management permission. The plugin reads chat history, checks the queue, and uses the selected message’s saved record and uploaded files on the host to recover attachments and generate previews. When you send, Paseo passes the edited prompt, attachments, and relevant history to your configured agent provider. Rewinding doesn’t erase copies the provider may already have received.
