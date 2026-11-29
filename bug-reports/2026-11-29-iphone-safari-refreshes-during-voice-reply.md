# iPhone Safari refreshes while speaking a reply

- **Reported:** 2026-11-29
- **Page or area:** Ask Titus voice replies
- **Browser/device:** Safari on iPhone; iOS version and iPhone model not recorded

## What happened

After I asked verbally, “What did you do at Illumina and UOB?”, the transcription was accurate. The agent streamed a text reply, then began speaking it. When speech playback started, Safari refreshed the page.

A verbal “Hello” query worked: the agent replied in text and spoke the reply without refreshing. The issue may depend on the reply or its length, but that is not confirmed. On a computer, the Illumina and UOB query completed and was spoken without a refresh.

## What I expected

The reply should finish speaking without Safari refreshing or losing the conversation. If voice playback cannot be supported reliably on a device, it should fail gracefully or be disabled for that device.

## Steps to reproduce
1. On an iPhone in Safari, open Ask Titus and ask verbally, “What did you do at Illumina and UOB?”
2. Wait for the text reply to stream and voice playback to begin.
3. Observe Safari refresh the page when speech starts.

## Extra context

The cause is unknown; a memory issue is one possibility. A short “Hello” reply worked on the same iPhone, so the failure may depend on the reply rather than voice playback in general. Compare longer or more complex spoken replies across supported iPhone models and browsers before choosing a device-based workaround.
