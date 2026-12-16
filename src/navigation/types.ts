export type RootStackParamList = {
  Home: undefined;
  NewSheet: { groupId?: string } | undefined;
  Sheet: { sheetId: string };
  AddGame: { sheetId: string; gameId?: string };
  Groups: undefined;
  GroupRankings: { groupId: string };
  Players: undefined;
  Settings: undefined;
  JoinGroup: { key?: string } | undefined;
  JoinReview: { key: string };
  ImportReview: { fileUri: string };
  PaperSheetStart: undefined;
  PaperSheetGrid: undefined;
};
