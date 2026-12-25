import { auth } from "@/auth";
import { redirect } from "next/navigation";

/**
 * Layout principal del panel SUPER_ADMIN (/admin)
 * La navegación administrativa está unificada en el Navigation Drawer (menú hamburguesa)
 * para evitar duplicidad visual en escritorio y móviles.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (!session?.user || session.user.role !== "SUPER_ADMIN") {
    redirect("/");
  }

  return (
    <div className="min-h-screen bg-slate-950">
      <div className="container mx-auto px-3 sm:px-6 md:px-8 py-4 sm:py-6 md:py-8 max-w-6xl min-w-0 w-full overflow-x-clip">
        {children}
      </div>
    </div>
  );
}
