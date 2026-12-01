import settings from './customization.json'

type Category = { label: string; options: { id: string; label: string }[] }
type Customization = {
  customerHome: { title: string; description: string } | null
  inquiries: { category: Category | null; defaultNextAction: string | null }
}

export const customization: Customization = settings
