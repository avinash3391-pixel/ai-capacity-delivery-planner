import { DefaultAzureCredential } from '@azure/identity';
import { ServiceBusClient, type ServiceBusSender } from '@azure/service-bus';
import { BlobServiceClient } from '@azure/storage-blob';
import { log } from '@planner/platform';
import type { BlobStore, BusMessage, MessageBus, PlannerTopic } from './ports.js';
import { subscriptionAccepts } from './ports.js';

export const PLANNER_EVENTS_TOPIC = 'planner-events';

/** One topic; the event type travels as the message subject and subscribers filter on it. */
export class ServiceBusMessageBus implements MessageBus {
  private sender?: ServiceBusSender;

  constructor(private readonly client: ServiceBusClient) {}

  static fromConfig(options: { connectionString?: string; namespace?: string }): ServiceBusMessageBus {
    if (options.connectionString) return new ServiceBusMessageBus(new ServiceBusClient(options.connectionString));
    if (options.namespace) {
      return new ServiceBusMessageBus(new ServiceBusClient(options.namespace, new DefaultAzureCredential()));
    }
    throw new Error('Service Bus requires a connection string or a fully qualified namespace.');
  }

  async publish(message: BusMessage) {
    this.sender ??= this.client.createSender(PLANNER_EVENTS_TOPIC);
    await this.sender.sendMessages({
      messageId: message.id,
      subject: message.topic,
      contentType: 'application/json',
      applicationProperties: { teamId: message.teamId },
      body: message.payload
    });
  }

  async subscribe(subscription: string, handler: (message: BusMessage) => Promise<void>) {
    const receiver = this.client.createReceiver(PLANNER_EVENTS_TOPIC, subscription);
    const handle = receiver.subscribe({
      processMessage: async (received) => {
        // Every subscription sees the whole topic; handle only this subscription's subjects (others complete).
        if (!subscriptionAccepts(subscription, String(received.subject))) return;
        await handler({
          id: String(received.messageId),
          topic: received.subject as PlannerTopic,
          teamId: String(received.applicationProperties?.teamId ?? ''),
          payload: received.body as Record<string, unknown>
        });
      },
      // The SDK abandons a failed message (redelivery, then dead-letter after MaxDeliveryCount); record why.
      processError: async ({ error, entityPath }) => {
        log('error', 'service bus processing failed', { entityPath, error });
      }
    });
    return async () => {
      await handle.close();
      await receiver.close();
    };
  }

  async close() {
    await this.sender?.close();
    await this.client.close();
  }
}

export class AzureBlobStore implements BlobStore {
  constructor(private readonly client: BlobServiceClient) {}

  static fromConfig(options: { connectionString?: string; accountUrl?: string }): AzureBlobStore {
    if (options.connectionString)
      return new AzureBlobStore(BlobServiceClient.fromConnectionString(options.connectionString));
    if (options.accountUrl)
      return new AzureBlobStore(new BlobServiceClient(options.accountUrl, new DefaultAzureCredential()));
    throw new Error('Blob storage requires a connection string or an account URL.');
  }

  async put(container: string, name: string, body: string | Buffer, contentType = 'application/json') {
    const containerClient = this.client.getContainerClient(container);
    await containerClient.createIfNotExists();
    const buffer = Buffer.from(body);
    await containerClient.getBlockBlobClient(name).upload(buffer, buffer.length, {
      blobHTTPHeaders: { blobContentType: contentType }
    });
  }

  async get(container: string, name: string) {
    const blob = this.client.getContainerClient(container).getBlockBlobClient(name);
    if (!(await blob.exists())) return undefined;
    return blob.downloadToBuffer();
  }

  async exists(container: string, name: string) {
    return this.client.getContainerClient(container).getBlockBlobClient(name).exists();
  }
}
