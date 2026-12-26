import type { PaginationState, RowSelectionState, SortingState } from '@tanstack/react-table'
import { createContext, useContext, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { Outlet } from 'react-router-dom'
import { emptyFilters } from './candidate-model'
import type { CandidateFilters } from './candidate-model'
import type { CandidateId } from '../../domain/recruitment'
import type { CandidateApplicationFilterStatus } from '../../data/dashboard-dto'
import { useWorkspacePreferences } from '../../app/workspace-preferences'

interface CandidateView {
  search: string
  applicationStatus: CandidateApplicationFilterStatus | ''
  filters: CandidateFilters
  sorting: SortingState
  pagination: PaginationState
  selection: RowSelectionState
}

const CandidateViewContext = createContext<{
  view: CandidateView
  update: Dispatch<SetStateAction<CandidateView>>
  scroll: RefObject<{ page: number; table: number }>
  navigation: RefObject<CandidateId[]>
} | null>(null)

export function CandidatesState() {
  const { preferences } = useWorkspacePreferences()
  const [view, update] = useState<CandidateView>({
    search: '', applicationStatus: '', filters: emptyFilters, sorting: [{ id: 'applied', desc: true }],
    pagination: { pageIndex: 0, pageSize: preferences.pageSize }, selection: {},
  })
  const scroll = useRef({ page: 0, table: 0 })
  const navigation = useRef<CandidateId[]>([])
  return <CandidateViewContext.Provider value={{ view, update, scroll, navigation }}><Outlet /></CandidateViewContext.Provider>
}

export function useCandidatesView() {
  const context = useContext(CandidateViewContext)
  if (!context) throw new Error('Candidates workspace state is missing')
  return context
}
