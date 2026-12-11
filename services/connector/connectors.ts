import { HttpService } from "../http";
import type {
  Connection,
  ConnectionCheck,
  ConnectionInput,
  ConnectionUpdate,
  ConnectorLink,
  ConnectorProvider,
} from "@/dto/connector/connector";

// The organisation's connections to outside systems (T2.10.20); admin only.
export class ConnectorService extends HttpService {
  async providers() {
    return this.get<ConnectorProvider[]>("/connectors/providers");
  }

  async list() {
    return this.get<Connection[]>("/connectors");
  }

  async create(input: ConnectionInput) {
    return this.post<Connection>("/connectors", input);
  }

  async update(id: number, changes: ConnectionUpdate) {
    return this.patch<Connection>(`/connectors/${id}`, changes);
  }

  async remove(id: number) {
    return this.delete<void>(`/connectors/${id}`);
  }

  async test(id: number) {
    return this.post<ConnectionCheck>(`/connectors/${id}/test`, {});
  }

  async links(id: number) {
    return this.get<ConnectorLink[]>(`/connectors/${id}/links`);
  }

  async retry(id: number, linkId: number) {
    return this.post<ConnectorLink>(`/connectors/${id}/links/${linkId}/retry`, {});
  }
}
