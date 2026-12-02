import { Suspense } from "react"
import { DetailSkeleton } from "@/components/detail-skeleton"
import ProjectDetail from "./project-detail"

export default function ProjectDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense fallback={<DetailSkeleton caption="Загружается проект" />}>
      <ProjectDetailLoader params={params} />
    </Suspense>
  )
}

async function ProjectDetailLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <ProjectDetail projectId={id} />
}
