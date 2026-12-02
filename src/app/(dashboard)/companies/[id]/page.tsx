import { Suspense } from "react"
import { DetailSkeleton } from "@/components/detail-skeleton"
import CompanyDetail from "./company-detail"

export default function CompanyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  return (
    <Suspense fallback={<DetailSkeleton caption="Загружается компания" />}>
      <CompanyDetailLoader params={params} />
    </Suspense>
  )
}

async function CompanyDetailLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <CompanyDetail companyId={id} />
}
