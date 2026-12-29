# Edit and resend for Paseo

[简体中文](README.md)

To correct a prompt or retry a failed turn, click the **pencil** below your message. Edit the text or resend it as written.

![Editing a sent prompt in the composer and choosing between the current chat and a new chat](assets/composer.png)

## Choose what to keep

- **Current chat** removes the selected message and everything after it, then sends your edit. **File changes stay in place.** This option requires an agent that can rewind the conversation without reverting files.
- **New chat** keeps the original chat intact. It opens a chat in the same workspace with a summary of the history before the selected message. Long histories may be shortened. This is the default when editing an older message.

## Edit and send

On desktop or web, hover over your message and click the pencil next to Copy. By default, your message opens in the **Composer** at the bottom of the chat. Use the send arrow in the lower right. Sending successfully or canceling restores your previous text draft.

Under **Plugins → Edit and resend → Edit location**, choose **Inline** or **Separate panel** to edit without using the composer. Both have their own send button. Use either if your draft already has attachments.

On a phone, tap **Edit message** above the composer. Use **Choose message** to search earlier message previews. In a mobile browser, you can also tap the pencil below a message.

## Before and after sending

- **Check attachments.** Tap a thumbnail to enlarge it. Swipe to see more attachments. Clear the text to send just the attachments. If a file is missing, restore it or reattach it in the regular composer.
- **Stop waiting.** While this option is visible, you can stop the operation and keep your edit. Once the rewind starts, you can’t use it to undo the rewind.
- **Delivery uncertain?** Copy your edit and check the chat and queue before retrying. Rewinding and sending are separate steps, so the original message may already be gone.

## Install

Both the Paseo app and host require **0.23.0 or later**. Enable plugins on your host, then choose one of these methods.

**From npm**

```sh
paseo plugin install npm:message-edit-paseo
```

**From a ZIP file**: Extract the archive and run this in the folder that contains `paseo-plugin.json`:

```sh
paseo plugin install "$PWD"
```

Keep the folder in place after installation. The plugin follows Paseo’s language setting, with English and Simplified Chinese available. See the [plugin overview](OVERVIEW.md) for image previews, permissions, and data use.
