import { Schema as S } from "effect";
import { Book, BookId } from "./library.ts";

// One display book per work. The representative comes first, followed by
// its active siblings in shelf preference order, regardless of physical bay.
export const RoomWork = S.Struct({ book: Book, editionIds: S.Array(BookId) });
export interface RoomWork extends S.Schema.Type<typeof RoomWork> {}

export const RoomCatalog = S.Struct({ works: S.Array(RoomWork) });
export interface RoomCatalog extends S.Schema.Type<typeof RoomCatalog> {}
